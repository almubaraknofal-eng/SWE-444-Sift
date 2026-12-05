/**
 * The seam between the scheduler and the crawler.
 *
 * The scheduled job (crawl-job.ts) decides WHICH banks are due and calls `runCrawlForBank` for
 * each one, in turn. The crawler itself is SFT-49 (`crawlBank` in polite-crawler.ts, PR #38).
 * Wiring it in means replacing the body of `runCrawlForBank` below: build the crawl options from
 * `bank.entryUrls`, pass `context.signal` through so a shutdown stops the crawl between pages,
 * record the CrawlRun, and return the counts. Nothing else in the worker has to change.
 */
import type { CrawlRunStatus, Locale } from "@sift/db";
import type { Logger } from "./log.js";

/** What the job hands the crawler: one active bank and where to start. */
export interface BankToCrawl {
  id: string;
  slug: string;
  nameEn: string;
  homepageUrl: string;
  /** How often this bank is re-checked, in days (Bank.crawlCadenceDays, SFT-48). */
  crawlCadenceDays: number;
  entryUrls: Array<{ url: string; locale: Locale | null }>;
  /** The most recent CrawlRun for this bank, if any. */
  lastRun: { startedAt: Date; status: CrawlRunStatus } | null;
}

export interface CrawlContext {
  /** Aborted on shutdown. The crawler should stop between requests and record a partial run. */
  signal: AbortSignal;
  log: Logger;
}

export type CrawlOutcome =
  | { status: "completed"; pagesFetched: number; cardsFound: number }
  | { status: "skipped"; reason: string };

export type CrawlForBank = (bank: BankToCrawl, context: CrawlContext) => Promise<CrawlOutcome>;

/**
 * Placeholder until SFT-49 lands: it contacts no bank and writes nothing, so the deployed worker
 * is safe to run before the crawler exists.
 */
export const runCrawlForBank: CrawlForBank = async (bank) => ({
  status: "skipped",
  reason: `crawler not wired in yet (SFT-49); would start from ${bank.entryUrls.length} entry URL(s)`,
});
