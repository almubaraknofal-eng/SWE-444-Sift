/**
 * The ingestion worker process (SFT-52). Start it with `node dist/main.js`.
 *
 * A long-lived process with an in-process scheduler: every INGEST_CRON tick (default hourly, UTC)
 * it checks which active banks are due and crawls them one after another. It serves no HTTP at
 * all, so there is no request timeout to hit: a crawl may take as long as it needs.
 *
 *   node dist/main.js          run as the worker (what Railway runs)
 *   node dist/main.js --once   one due-banks check, then exit (manual run, or a cron-style host)
 *   node dist/main.js --bank <slug>   crawl that one active bank now, due or not, then exit
 *                                     (recorded as a manual run; refused if one is already running)
 *
 * It never runs migrations: the web deploy (.github/workflows/deploy.yml) owns `prisma migrate`.
 */
import { Cron } from "croner";
import {
  cardIdentityKey,
  finishCrawlRun,
  markCardsVerified,
  prisma,
  reconcileBankRun,
  saveDiscoveryCandidates,
  startCrawlRun,
} from "@sift/db";
import { checkBrowser } from "./browser.js";
import { readConfig, type WorkerConfig } from "./config.js";
import { createBankCrawler } from "./crawl.js";
import { createExtractor } from "./extract/extractor.js";
import { modelClientFromEnv } from "./extract/openai-compatible.js";
import { extractAndRecord } from "./extract/record.js";
import { CRAWLER_USER_AGENT, crawlBank } from "./polite-crawler.js";
import { createPlaywrightRenderer } from "./render.js";
import { createCrawlJob, loadActiveBanks } from "./crawl-job.js";
import { createLogger, errorFields, type Logger } from "./log.js";
import { createJobRunner, type Job } from "./runner.js";
import { installShutdown } from "./shutdown.js";
import { runSmoke } from "./smoke.js";

const log = createLogger({
  service: "ingest",
  deploymentId: process.env.RAILWAY_DEPLOYMENT_ID ?? "local",
});

function fail(message: string, error?: unknown): never {
  log.error(message, { event: "worker.fatal", ...(error === undefined ? {} : errorFields(error)) });
  process.exit(1);
}

process.on("unhandledRejection", (reason) => fail("Unhandled promise rejection", reason));
process.on("uncaughtException", (error) => fail("Uncaught exception", error));

async function startupBrowserCheck(config: WorkerConfig, log: Logger): Promise<void> {
  if (!config.browserCheckOnStart) {
    log.info("Startup browser check disabled", { event: "browser.check.skipped" });
    return;
  }
  try {
    const result = await checkBrowser();
    log.info("Browser check passed", { event: "browser.check.ok", ...result });
  } catch (error) {
    fail("Browser check failed: Chromium could not be launched", error);
  }
}

async function main(): Promise<void> {
  let config: WorkerConfig;
  try {
    config = readConfig();
  } catch (error) {
    fail("Invalid worker configuration", error);
  }
  if (!process.env.DATABASE_URL) {
    fail("DATABASE_URL is not set. Point it at the same database as the web app.");
  }
  const once = process.argv.includes("--once");
  const bankArg = process.argv.indexOf("--bank");
  const bankSlug = bankArg === -1 ? null : (process.argv[bankArg + 1] ?? "");

  // Extraction is off until EXTRACTOR_BASE_URL and EXTRACTOR_MODEL are set (SFT-61): the
  // worker then still crawls, discovers and records runs, but creates no pending requests.
  const modelClient = modelClientFromEnv();
  const extractor = modelClient ? createExtractor(modelClient) : null;
  const crawlForBank = createBankCrawler({
    startRun: (bankId, trigger) => startCrawlRun(bankId, trigger),
    finishRun: (runId, result) => finishCrawlRun(runId, result),
    crawl: crawlBank,
    saveDiscovery: (runId, decisions) => saveDiscoveryCandidates(runId, decisions),
    reconcile: (input) => reconcileBankRun(input),
    extractor,
    identityKey: cardIdentityKey,
    record: async (page, using, { bankId, runId, signal }) => {
      const result = await extractAndRecord(page, using, { bankId, crawlRunId: runId, signal });
      return {
        created: result.recorded,
        unchangedCardId:
          !result.recorded && result.reason === "unchanged" ? result.cardId : undefined,
      };
    },
    markVerified: (cardIds) => markCardsVerified(cardIds),
    renderer: () => createPlaywrightRenderer({ userAgent: CRAWLER_USER_AGENT }),
  });
  const crawlJob = createCrawlJob({
    loadBanks: () => loadActiveBanks(prisma),
    crawl: crawlForBank,
    maxBanksPerTick: config.maxBanksPerTick,
  });
  const runner = createJobRunner(crawlJob, log);

  if (bankSlug !== null) {
    const bank = (await loadActiveBanks(prisma)).find((b) => b.slug === bankSlug);
    if (!bank) fail(`No active bank with slug "${bankSlug}". See /admin/banks for the slugs.`);
    const controller = new AbortController();
    process.once("SIGINT", () => controller.abort());
    process.once("SIGTERM", () => controller.abort());
    try {
      const outcome = await crawlForBank(bank, {
        signal: controller.signal,
        log: log.child({ bank: bank.slug }),
        trigger: "manual",
      });
      log.info("Manual crawl finished", { event: "manual.finished", ...outcome });
      await prisma.$disconnect();
      process.exit(outcome.status === "completed" ? 0 : 1);
    } catch (error) {
      log.error("Manual crawl failed", { event: "manual.failed", error: (error as Error).message });
      await prisma.$disconnect();
      process.exit(1);
    }
  }

  if (once) {
    const result = await runner.tick("once");
    await prisma.$disconnect();
    process.exit(result === "completed" ? 0 : 1);
  }

  await startupBrowserCheck(config, log);

  let cron: Cron;
  try {
    cron = new Cron(config.cron, { name: "crawl-due-banks", timezone: "UTC" }, () => {
      void runner.tick("schedule");
    });
  } catch (error) {
    fail(`INGEST_CRON is not a valid cron expression: ${config.cron}`, error);
  }

  installShutdown({
    log,
    hardTimeoutMs: config.shutdownGraceMs + 4_000,
    onShutdown: async () => {
      cron.stop();
      const stopped = await runner.stop(config.shutdownGraceMs);
      log.info("Scheduler stopped", { event: "scheduler.stopped", job: stopped });
      await prisma.$disconnect();
      return stopped === "timed_out" ? 1 : 0;
    },
  });

  log.info("Worker started", {
    event: "worker.started",
    cron: config.cron,
    timezone: "UTC",
    nextRun: cron.nextRun()?.toISOString() ?? null,
    runOnStart: config.runOnStart,
    maxBanksPerTick: config.maxBanksPerTick,
    extractor: extractor?.id ?? "off",
    smokeMinutes: config.smokeMinutes,
    shutdownGraceMs: config.shutdownGraceMs,
    node: process.version,
  });

  if (config.smokeMinutes) {
    const durationMs = config.smokeMinutes * 60_000;
    const smokeJob: Job = async ({ signal, log }) => {
      await runSmoke({ durationMs, signal, log });
    };
    void runner.tick("startup-smoke", smokeJob);
  } else if (config.runOnStart) {
    void runner.tick("startup");
  }
}

void main().catch((error: unknown) => fail("Worker failed to start", error));
