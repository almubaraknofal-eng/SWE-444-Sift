/**
 * The scheduled job: find the active banks that are due for a crawl and crawl them one at a time.
 *
 * A bank is due when its last crawl started at least `crawlCadenceDays` ago, or it has never been
 * crawled. Banks are crawled in turn, not in parallel, so the worker holds one browser and one
 * bank's worth of politeness delays at a time.
 */
import type { PrismaClient } from "@sift/db";
import type { BankToCrawl, CrawlForBank } from "./crawl.js";
import { errorFields } from "./log.js";
import type { Job } from "./runner.js";

const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * A run still marked `running` after this long is treated as dead (its worker was killed), so it
 * no longer blocks the bank. Below this, a `running` row means another worker instance (for
 * example the old deployment during a redeploy) is crawling the bank right now.
 */
export const STALE_RUNNING_MS = 6 * 60 * 60 * 1000;

export type DueDecision =
  | { due: true; reason: "never_crawled" | "cadence_elapsed" | "stale_running_run" }
  | { due: false; reason: "no_entry_urls" | "already_running" | "not_due_yet" };

export function isBankDue(bank: BankToCrawl, now: Date): DueDecision {
  if (bank.entryUrls.length === 0) return { due: false, reason: "no_entry_urls" };
  const last = bank.lastRun;
  if (!last) return { due: true, reason: "never_crawled" };
  const age = now.getTime() - last.startedAt.getTime();
  if (last.status === "running") {
    return age < STALE_RUNNING_MS
      ? { due: false, reason: "already_running" }
      : { due: true, reason: "stale_running_run" };
  }
  return age >= bank.crawlCadenceDays * DAY_MS
    ? { due: true, reason: "cadence_elapsed" }
    : { due: false, reason: "not_due_yet" };
}

/** Reads the active banks, their entry URLs and their latest run. Read-only. */
export async function loadActiveBanks(prisma: PrismaClient): Promise<BankToCrawl[]> {
  const banks = await prisma.bank.findMany({
    where: { active: true },
    orderBy: { slug: "asc" },
    select: {
      id: true,
      slug: true,
      nameEn: true,
      homepageUrl: true,
      crawlCadenceDays: true,
      entryUrls: { select: { url: true, locale: true }, orderBy: { createdAt: "asc" } },
      crawlRuns: {
        select: { startedAt: true, status: true },
        orderBy: { startedAt: "desc" },
        take: 1,
      },
    },
  });
  return banks.map(({ crawlRuns, ...bank }) => ({ ...bank, lastRun: crawlRuns[0] ?? null }));
}

export interface CrawlJobDeps {
  loadBanks: () => Promise<BankToCrawl[]>;
  crawl: CrawlForBank;
  now?: () => Date;
  /**
   * Banks crawled per tick at most (S-48: staggered). With an hourly tick and the default of 1,
   * banks that fall due together are spread an hour apart, and each keeps its own weekly slot.
   */
  maxBanksPerTick?: number;
}

export const DEFAULT_MAX_BANKS_PER_TICK = 1;

/** Longest-waiting first: never crawled, then the oldest last run. */
function waitingLongest(a: BankToCrawl, b: BankToCrawl): number {
  const at = (bank: BankToCrawl) => bank.lastRun?.startedAt.getTime() ?? -Infinity;
  return at(a) - at(b) || a.slug.localeCompare(b.slug);
}

export function createCrawlJob({
  loadBanks,
  crawl,
  now = () => new Date(),
  maxBanksPerTick = DEFAULT_MAX_BANKS_PER_TICK,
}: CrawlJobDeps): Job {
  return async ({ signal, log }) => {
    const banks = await loadBanks();
    const checkedAt = now();
    const decisions = banks.map((bank) => ({ bank, decision: isBankDue(bank, checkedAt) }));
    const due = decisions
      .filter((d) => d.decision.due)
      .sort((a, b) => waitingLongest(a.bank, b.bank))
      .slice(0, Math.max(1, maxBanksPerTick));
    log.info("Checked which banks are due", {
      event: "banks.checked",
      active: banks.length,
      due: decisions.filter((d) => d.decision.due).length,
      thisTick: due.map((d) => d.bank.slug),
      banks: decisions.map((d) => ({ slug: d.bank.slug, ...d.decision })),
    });

    for (const { bank } of due) {
      if (signal.aborted) {
        log.warn("Stopping before the next bank: shutdown requested", {
          event: "banks.aborted",
          nextBank: bank.slug,
        });
        return;
      }
      const bankLog = log.child({ bank: bank.slug });
      const startedAt = Date.now();
      try {
        const outcome = await crawl(bank, { signal, log: bankLog });
        bankLog.info("Bank crawl finished", {
          event: "bank.finished",
          durationMs: Date.now() - startedAt,
          ...outcome,
        });
      } catch (error) {
        // One bank failing must not stop the others.
        bankLog.error("Bank crawl failed", {
          event: "bank.failed",
          durationMs: Date.now() - startedAt,
          ...errorFields(error),
        });
      }
    }
  };
}
