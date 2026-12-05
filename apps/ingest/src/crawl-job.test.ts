import assert from "node:assert/strict";
import test from "node:test";
import { readConfig } from "./config.js";
import type { BankToCrawl, CrawlForBank } from "./crawl.js";
import { createCrawlJob, isBankDue, STALE_RUNNING_MS } from "./crawl-job.js";
import { createMemoryLogger } from "./log.js";
import { runSmoke } from "./smoke.js";

const NOW = new Date("2026-11-29T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

function bank(overrides: Partial<BankToCrawl> = {}): BankToCrawl {
  return {
    id: "b1",
    slug: "alpha",
    nameEn: "Alpha Bank",
    homepageUrl: "https://alpha.example.test",
    crawlCadenceDays: 7,
    entryUrls: [{ url: "https://alpha.example.test/cards", locale: "en" }],
    lastRun: null,
    ...overrides,
  };
}

test("isBankDue follows the bank's crawl cadence", () => {
  assert.deepEqual(isBankDue(bank(), NOW), { due: true, reason: "never_crawled" });
  assert.equal(isBankDue(bank({ entryUrls: [] }), NOW).reason, "no_entry_urls");

  const ran = (daysAgo: number, status: "succeeded" | "failed" | "running" = "succeeded") => ({
    startedAt: new Date(NOW.getTime() - daysAgo * DAY),
    status,
  });
  assert.equal(isBankDue(bank({ lastRun: ran(6.9) }), NOW).due, false);
  assert.equal(isBankDue(bank({ lastRun: ran(7) }), NOW).reason, "cadence_elapsed");
  assert.equal(isBankDue(bank({ crawlCadenceDays: 1, lastRun: ran(1) }), NOW).due, true);
});

test("a recent running run blocks the bank; a stale one does not", () => {
  const running = (ageMs: number) =>
    bank({ lastRun: { startedAt: new Date(NOW.getTime() - ageMs), status: "running" } });
  assert.equal(isBankDue(running(60_000), NOW).reason, "already_running");
  assert.equal(isBankDue(running(STALE_RUNNING_MS), NOW).reason, "stale_running_run");
});

const done = {
  status: "completed",
  runId: "run",
  pagesFetched: 3,
  candidatesFound: 1,
  requestsCreated: 1,
  errorCount: 0,
} as const;

test("the job crawls only due banks, longest-waiting first, and survives one failing", async () => {
  const log = createMemoryLogger();
  const crawled: string[] = [];
  const crawl: CrawlForBank = async (b) => {
    crawled.push(b.slug);
    if (b.slug === "beta") throw new Error("boom");
    return done;
  };
  const banks = [
    bank({ slug: "alpha" }),
    bank({ slug: "beta" }),
    bank({ slug: "gamma", lastRun: { startedAt: NOW, status: "succeeded" } }),
    bank({ slug: "delta" }),
  ];
  const job = createCrawlJob({
    loadBanks: async () => banks,
    crawl,
    now: () => NOW,
    maxBanksPerTick: 10,
  });
  await job({ signal: new AbortController().signal, reason: "test", log });

  assert.deepEqual(crawled, ["alpha", "beta", "delta"]);
  assert.equal(log.lines.filter((l) => l.event === "bank.failed").length, 1);
  assert.equal(log.lines.filter((l) => l.event === "bank.finished").length, 2);
});

test("the job stops between banks once shutdown is requested", async () => {
  const controller = new AbortController();
  const crawled: string[] = [];
  const crawl: CrawlForBank = async (b) => {
    crawled.push(b.slug);
    controller.abort();
    return { status: "skipped", reason: "test" };
  };
  const job = createCrawlJob({
    loadBanks: async () => [bank({ slug: "alpha" }), bank({ slug: "beta" })],
    crawl,
    now: () => NOW,
    maxBanksPerTick: 10,
  });
  const log = createMemoryLogger();
  await job({ signal: controller.signal, reason: "test", log });
  assert.deepEqual(crawled, ["alpha"]);
  assert.ok(log.lines.some((l) => l.event === "banks.aborted"));
});

test("banks due together are staggered: one per tick, longest-waiting first", async () => {
  const daysAgo = (d: number) => ({
    startedAt: new Date(NOW.getTime() - d * 86_400_000),
    status: "succeeded" as const,
  });
  const banks = [
    bank({ slug: "alpha", lastRun: daysAgo(8) }),
    bank({ slug: "beta", lastRun: daysAgo(10) }),
    bank({ slug: "gamma", lastRun: null }),
  ];
  const ticks: string[][] = [];
  for (let tick = 0; tick < 3; tick++) {
    const crawled: string[] = [];
    const job = createCrawlJob({
      loadBanks: async () => banks,
      crawl: async (b) => {
        crawled.push(b.slug);
        b.lastRun = { startedAt: NOW, status: "succeeded" };
        return done;
      },
      now: () => NOW,
    });
    await job({ signal: new AbortController().signal, reason: "test", log: createMemoryLogger() });
    ticks.push(crawled);
  }
  assert.deepEqual(ticks, [["gamma"], ["beta"], ["alpha"]]);
});

test("the smoke job heartbeats and completes, or stops when aborted", async () => {
  const log = createMemoryLogger();
  assert.equal(await runSmoke({ durationMs: 60, heartbeatMs: 20, log }), "completed");
  assert.ok(log.lines.filter((l) => l.event === "smoke.heartbeat").length >= 2);

  const controller = new AbortController();
  setTimeout(() => controller.abort(), 20);
  const aborted = await runSmoke({
    durationMs: 60_000,
    heartbeatMs: 10_000,
    signal: controller.signal,
    log: createMemoryLogger(),
  });
  assert.equal(aborted, "aborted");
});

test("config defaults suit Railway and the grace period follows the draining time", () => {
  const defaults = readConfig({});
  assert.equal(defaults.cron, "0 * * * *");
  assert.equal(defaults.browserCheckOnStart, true);
  assert.equal(defaults.runOnStart, false);
  assert.equal(defaults.smokeMinutes, null);
  assert.equal(defaults.shutdownGraceMs, 25_000);

  assert.equal(readConfig({ RAILWAY_DEPLOYMENT_DRAINING_SECONDS: "60" }).shutdownGraceMs, 55_000);
  assert.equal(readConfig({ INGEST_SMOKE_MINUTES: "10" }).smokeMinutes, 10);
  assert.equal(readConfig({ INGEST_BROWSER_CHECK_ON_START: "false" }).browserCheckOnStart, false);
  assert.throws(() => readConfig({ INGEST_RUN_ON_START: "maybe" }));
  assert.throws(() => readConfig({ INGEST_SMOKE_MINUTES: "-1" }));
});
