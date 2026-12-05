/**
 * One bank's crawl, end to end (SFT-70 S-48): the seam between the scheduler and the pipeline.
 *
 *   open a CrawlRun (refused if one is already running for the bank)
 *   → crawl the bank's entry URLs politely (SFT-49), rendering shells in Chromium (SFT-51)
 *   → discover card pages (SFT-50) and store the discovery trail
 *   → fetch candidates the crawl did not reach (sitemap finds), one per canonical URL (S-43)
 *   → extract each into a pending request (S-44/S-45/S-46), when an extractor is configured
 *   → close the run with its counts and every error with its URL (S-29)
 *
 * Nothing here publishes anything: every card waits for an administrator.
 */
import type { CrawlPresence, CrawlRunStatus, FinishCrawlRun, Locale } from "@sift/db";
import {
  discoverCardPages,
  type CardPageClassifier,
  type DiscoveryRecord,
  type DiscoveryResult,
} from "./discovery.js";
import type { Extractor } from "./extract/extractor.js";
import type { Logger } from "./log.js";
import {
  canonicalUrl,
  type CrawlOptions,
  type CrawlResult,
  type CrawledPage,
} from "./polite-crawler.js";
import type { PageRenderer } from "./render.js";
import { robotsAllows } from "./robots.js";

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
  /** Aborted on shutdown. The crawler stops between requests and the run is recorded as failed. */
  signal: AbortSignal;
  log: Logger;
  /** What started it: the schedule, or a manual run. */
  trigger?: "scheduled" | "manual";
}

export type CrawlOutcome =
  | {
      status: "completed" | "aborted_guard";
      runId: string;
      pagesFetched: number;
      candidatesFound: number;
      requestsCreated: number;
      errorCount: number;
    }
  | { status: "skipped"; reason: string };

export type CrawlForBank = (bank: BankToCrawl, context: CrawlContext) => Promise<CrawlOutcome>;

// ─── De-duplication within a run (S-43) ─────────────────────────────────────

/**
 * The key one card page is known by within a run: the crawler's canonical URL (no fragment, no
 * tracking parameters) without a trailing slash. /cards/gold, /cards/gold/ and
 * /cards/gold?utm_source=x#fees are one page.
 */
export function pageKey(url: string): string {
  const parsed = new URL(url);
  if (parsed.pathname.length > 1) parsed.pathname = parsed.pathname.replace(/\/+$/, "");
  return parsed.toString();
}

export interface CandidatePage {
  /** The URL the request is recorded under (the first one found). */
  url: string;
  /** Other URLs that resolved to the same page in this run, kept with the request. */
  duplicateUrls: string[];
  html: string | null;
}

/** Group a run's candidates by page key, attaching the fetched HTML where the crawl has it. */
export function collapseCandidates(
  candidates: readonly DiscoveryRecord[],
  pages: readonly CrawledPage[],
): CandidatePage[] {
  const html = new Map<string, string>();
  for (const page of pages)
    if (!html.has(pageKey(page.url))) html.set(pageKey(page.url), page.html);
  const byKey = new Map<string, CandidatePage>();
  for (const candidate of candidates) {
    const key = pageKey(candidate.url);
    const existing = byKey.get(key);
    if (existing) {
      if (existing.url !== candidate.url && !existing.duplicateUrls.includes(candidate.url))
        existing.duplicateUrls.push(candidate.url);
      continue;
    }
    byKey.set(key, { url: candidate.url, duplicateUrls: [], html: html.get(key) ?? null });
  }
  return [...byKey.values()];
}

// ─── The pipeline ───────────────────────────────────────────────────────────

/** Candidate pages fetched and extracted per run at most: bounds load on the bank and AI cost. */
export const MAX_EXTRACTIONS_PER_RUN = 60;

export interface BankCrawlerDeps {
  startRun: (
    bankId: string,
    trigger: "scheduled" | "manual",
  ) => Promise<{ started: true; runId: string } | { started: false; reason: string }>;
  finishRun: (runId: string, result: FinishCrawlRun & { status: "failed" }) => Promise<void>;
  completeRun: (
    runId: string,
    result: Omit<FinishCrawlRun, "status" | "error">,
    presence: CrawlPresence,
  ) => Promise<{ status: "succeeded" | "aborted_guard" | "failed"; requestsCreated: number }>;
  crawl: (options: CrawlOptions) => Promise<CrawlResult>;
  saveDiscovery: (runId: string, decisions: DiscoveryRecord[]) => Promise<unknown>;
  /** Null while extraction is not configured: candidates are discovered and recorded only. */
  extractor: Extractor | null;
  /** Store one extraction as a pending request; true when a new request was created. */
  record: (
    page: { url: string; html: string; duplicateUrls: string[] },
    extractor: Extractor,
    context: { bankId: string; runId: string; signal: AbortSignal },
  ) => Promise<boolean>;
  classifier?: CardPageClassifier;
  /** Created lazily for the run and closed after it. */
  renderer?: () => PageRenderer;
  maxExtractions?: number;
}

export function createBankCrawler(deps: BankCrawlerDeps): CrawlForBank {
  const maxExtractions = deps.maxExtractions ?? MAX_EXTRACTIONS_PER_RUN;
  return async (bank, { signal, log, trigger = "scheduled" }) => {
    const entryUrls = bank.entryUrls.map((e) => e.url);
    if (entryUrls.length === 0) return { status: "skipped", reason: "no entry URLs" };
    const opened = await deps.startRun(bank.id, trigger);
    if (!opened.started) return { status: "skipped", reason: opened.reason };
    const { runId } = opened;
    const runLog = log.child({ runId });

    const errors: Array<{ url: string; detail: string }> = [];
    let pagesFetched = 0;
    let candidatesFound = 0;
    let requestsCreated = 0;
    let renderer: PageRenderer | undefined;
    const onEvent: CrawlOptions["onEvent"] = (event) => {
      if (event.type === "error" || event.type === "render_timeout")
        errors.push({ url: event.url, detail: `${event.type}: ${event.detail}` });
    };

    try {
      renderer = deps.renderer?.();
      const crawl = await deps.crawl({ entryUrls, signal, renderer, onEvent });
      pagesFetched = crawl.pages.length;
      if (crawl.status === "robots_unavailable") {
        throw new Error("robots.txt could not be read, so nothing was crawled");
      }
      const hostname = new URL(entryUrls[0] as string).hostname;
      const discovery: DiscoveryResult = await discoverCardPages(crawl, {
        hostname,
        classifier: deps.classifier,
      });
      await deps.saveDiscovery(runId, discovery.decisions);
      const candidates = collapseCandidates(discovery.candidates, crawl.pages);
      candidatesFound = candidates.length;
      const entries = new Set(entryUrls.map((url) => canonicalUrl(url)));
      const coverageIssue = errors.find(
        (entry) =>
          !/^error: HTTP (404|410)$/.test(entry.detail) || entries.has(canonicalUrl(entry.url)),
      );
      const incompleteReason =
        !crawl.robots ||
        !crawl.pages.some((page) => page.depth === 0) ||
        crawl.events.some(
          (event) => event.type === "excluded" && entries.has(canonicalUrl(event.url)),
        )
          ? "The primary entry pages could not be crawled."
          : crawl.pageCapHit ||
              crawl.depthCapHit ||
              crawl.events.some((event) => event.type === "cap")
            ? "The primary crawl reached a coverage limit."
            : coverageIssue
              ? `Primary discovery was incomplete at ${coverageIssue.url}: ${coverageIssue.detail}`
              : discovery.classifierPending
                ? "Card discovery left candidates awaiting classification."
                : undefined;
      runLog.info("Discovery finished", {
        event: "discovery.finished",
        pagesFetched,
        candidates: candidatesFound,
        collapsed: discovery.candidates.length - candidatesFound,
      });

      if (deps.extractor) {
        const toExtract = candidates.slice(0, maxExtractions);
        if (candidates.length > maxExtractions)
          errors.push({
            url: bank.homepageUrl,
            detail: `extraction cap: ${candidates.length - maxExtractions} candidate(s) left for the next run`,
          });
        // Candidates found only in a sitemap were not fetched by the link crawl: fetch them now,
        // one level deep, through the same politeness rules.
        const missing = toExtract.filter((c) => c.html === null).map((c) => c.url);
        if (missing.length > 0) {
          const extra = await deps.crawl({
            entryUrls: missing,
            maxDepth: 0,
            maxPages: missing.length,
            signal,
            renderer,
            onEvent,
          });
          pagesFetched += extra.pages.length;
          const fetched = new Map(extra.pages.map((p) => [pageKey(p.url), p.html]));
          for (const c of toExtract) c.html ??= fetched.get(pageKey(c.url)) ?? null;
        }
        for (const candidate of toExtract) {
          signal.throwIfAborted();
          if (candidate.html === null) continue; // its fetch error is already recorded
          try {
            const created = await deps.record(
              { url: candidate.url, html: candidate.html, duplicateUrls: candidate.duplicateUrls },
              deps.extractor,
              { bankId: bank.id, runId, signal },
            );
            if (created) requestsCreated += 1;
          } catch (error) {
            if (signal.aborted) throw error;
            errors.push({ url: candidate.url, detail: `extraction: ${(error as Error).message}` });
          }
        }
      }

      signal.throwIfAborted();
      const completion = await deps.completeRun(
        runId,
        {
          pagesFetched,
          candidatesFound,
          cardsFound: candidatesFound,
          requestsCreated,
          errors,
        },
        {
          foundUrls: discovery.candidates.map(({ url }) => url),
          uncertainUrls: [
            ...discovery.decisions
              .filter(({ decision }) => decision === "pending")
              .map(({ url }) => url),
            ...crawl.events
              .filter(({ type }) => type === "excluded" || type === "redirect")
              .map(({ url }) => url),
          ],
          coversUrl: (url) => {
            const canonical = canonicalUrl(url);
            return (
              !!crawl.robots &&
              !!canonical &&
              new URL(canonical).hostname === hostname &&
              robotsAllows(crawl.robots, canonical)
            );
          },
          incompleteReason,
        },
      );
      if (completion.status === "failed")
        return { status: "skipped", reason: "run already closed" };
      if (completion.status === "aborted_guard")
        runLog.warn("Crawl marked suspect; absence counters were held", {
          event: "crawl.aborted_guard",
        });
      return {
        status: completion.status === "succeeded" ? "completed" : "aborted_guard",
        runId,
        pagesFetched,
        candidatesFound,
        requestsCreated: completion.requestsCreated,
        errorCount: errors.length,
      };
    } catch (error) {
      const message = signal.aborted
        ? "Stopped by worker shutdown before finishing"
        : (error as Error).message;
      await deps.finishRun(runId, {
        status: "failed",
        pagesFetched,
        candidatesFound,
        cardsFound: candidatesFound,
        requestsCreated,
        errors,
        error: message,
      });
      throw error;
    } finally {
      await renderer?.close();
    }
  };
}
