/**
 * One bank's crawl, end to end (SFT-70 S-48): the seam between the scheduler and the pipeline.
 *
 *   open a CrawlRun (refused if one is already running for the bank)
 *   → crawl the bank's entry URLs politely (SFT-49), rendering shells in Chromium (SFT-51)
 *   → discover card pages (SFT-50) and store the discovery trail
 *   → fetch candidates the crawl did not reach (sitemap finds), one per canonical URL (S-43)
 *   → reconcile with the bank's cards: guard against a collapsed run, refresh cards whose page is
 *     byte-identical, count absences, raise withdrawal requests (S-51, S-20; reconcile.ts in @sift/db)
 *   → extract every other page into a pending request: a new card, or a change to a published
 *     card (S-44/S-45/S-46/S-37, SFT-66), when configured; a published card whose re-read page
 *     says the same thing is verified (S-20)
 *   → close the run with its counts and every error with its URL (S-29)
 *
 * Nothing here publishes anything: every card waits for an administrator.
 */
import type { CrawlRunStatus, Locale } from "@sift/db";
import { createHash } from "node:crypto";
import { cardPageKey } from "@sift/schema";
import {
  discoverCardPages,
  type CardPageClassifier,
  type DiscoveryRecord,
  type DiscoveryResult,
} from "./discovery.js";
import type { Extractor } from "./extract/extractor.js";
import type { Logger } from "./log.js";
import type { CrawlOptions, CrawlResult, CrawledPage } from "./polite-crawler.js";
import type { PageRenderer } from "./render.js";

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
      status: "completed";
      runId: string;
      pagesFetched: number;
      candidatesFound: number;
      requestsCreated: number;
      errorCount: number;
    }
  | { status: "skipped"; reason: string };

export type CrawlForBank = (bank: BankToCrawl, context: CrawlContext) => Promise<CrawlOutcome>;

// ─── De-duplication within a run (S-43) ─────────────────────────────────────

/** One card page's key within a run and against the catalogue (shared with @sift/db). */
export const pageKey = cardPageKey;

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

export type PageOrigin = "first_crawl" | "recheck";

/** The same hash @sift/db stores as source.content_hash for a recorded page. */
function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export interface BankCrawlerDeps {
  startRun: (
    bankId: string,
    trigger: "scheduled" | "manual",
  ) => Promise<{ started: true; runId: string } | { started: false; reason: string }>;
  finishRun: (
    runId: string,
    result: {
      status: "succeeded" | "failed" | "aborted_guard";
      pagesFetched: number;
      candidatesFound: number;
      cardsFound: number;
      requestsCreated: number;
      errors: Array<{ url: string; detail: string }>;
      error?: string | null;
    },
  ) => Promise<void>;
  crawl: (options: CrawlOptions) => Promise<CrawlResult>;
  saveDiscovery: (runId: string, decisions: DiscoveryRecord[]) => Promise<unknown>;
  /** Null while extraction is not configured: candidates are discovered and recorded only. */
  extractor: Extractor | null;
  /** Match the run's finds to the bank's cards (SFT-73/79/80; reconcileBankRun in @sift/db). */
  reconcile: (input: {
    bankId: string;
    runId: string;
    found: Array<{ url: string; duplicateUrls: string[]; contentHash: string | null }>;
  }) => Promise<
    | { suspect: true; reason: string; skipKeys: Set<string>; origin: PageOrigin }
    | {
        suspect: false;
        skipKeys: Set<string>;
        origin: PageOrigin;
        refreshed: string[];
        changed: string[];
        absent: string[];
        withdrawalRequests: string[];
      }
  >;
  /** The key a page is matched to a card by (cardIdentityKey in @sift/db). */
  identityKey: (url: string) => string;
  /**
   * Store one extraction as a pending request. `created` when a request was queued;
   * `unchangedCardId` when the page belongs to a published card and says the same thing.
   */
  record: (
    page: { url: string; html: string; duplicateUrls: string[]; origin: PageOrigin },
    extractor: Extractor,
    context: { bankId: string; runId: string; signal: AbortSignal },
  ) => Promise<{ created: boolean; unchangedCardId?: string }>;
  /** Refresh the verification date of cards confirmed unchanged (markCardsVerified). */
  markVerified: (cardIds: string[]) => Promise<unknown>;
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
    let suspect: string | null = null;
    const renderer = deps.renderer?.();
    const onEvent: CrawlOptions["onEvent"] = (event) => {
      if (event.type === "error" || event.type === "render_timeout")
        errors.push({ url: event.url, detail: `${event.type}: ${event.detail}` });
    };

    try {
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
      runLog.info("Discovery finished", {
        event: "discovery.finished",
        pagesFetched,
        candidates: candidatesFound,
        collapsed: discovery.candidates.length - candidatesFound,
      });

      // Candidates found only in a sitemap were not fetched by the link crawl: fetch them now,
      // one level deep, through the same politeness rules, so each can be matched and hashed.
      const inScope = candidates.slice(0, maxExtractions);
      if (candidates.length > maxExtractions)
        errors.push({
          url: bank.homepageUrl,
          detail: `candidate cap: ${candidates.length - maxExtractions} candidate(s) left for the next run`,
        });
      const missing = inScope.filter((c) => c.html === null).map((c) => c.url);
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
        for (const c of inScope) c.html ??= fetched.get(pageKey(c.url)) ?? null;
      }

      // What this run means for the bank's published cards (S-51, S-20), and which pages are new.
      const reconciled = await deps.reconcile({
        bankId: bank.id,
        runId,
        found: candidates.map((c) => ({
          url: c.url,
          duplicateUrls: c.duplicateUrls,
          contentHash: c.html === null ? null : sha256(c.html),
        })),
      });
      if (reconciled.suspect) {
        suspect = reconciled.reason;
        runLog.error("Suspect run: card count collapsed; nothing refreshed or counted as absent", {
          event: "run.suspect",
          reason: reconciled.reason,
        });
      } else {
        runLog.info("Published cards reconciled", {
          event: "cards.reconciled",
          refreshed: reconciled.refreshed.length,
          changed: reconciled.changed.length,
          absent: reconciled.absent.length,
          withdrawalRequests: reconciled.withdrawalRequests.length,
        });
      }

      if (deps.extractor) {
        // A candidate can stand for several URLs of one page (S-43): skip it if any is a skip key.
        const toExtract = inScope.filter(
          (c) =>
            ![c.url, ...c.duplicateUrls].some((u) => reconciled.skipKeys.has(deps.identityKey(u))),
        );
        const verified: string[] = [];
        for (const candidate of toExtract) {
          signal.throwIfAborted();
          if (candidate.html === null) continue; // its fetch error is already recorded
          try {
            const created = await deps.record(
              {
                url: candidate.url,
                html: candidate.html,
                duplicateUrls: candidate.duplicateUrls,
                origin: reconciled.origin,
              },
              deps.extractor,
              { bankId: bank.id, runId, signal },
            );
            if (created.created) requestsCreated += 1;
            if (created.unchangedCardId) verified.push(created.unchangedCardId);
          } catch (error) {
            if (signal.aborted) throw error;
            errors.push({ url: candidate.url, detail: `extraction: ${(error as Error).message}` });
          }
        }
        // A suspect run refreshes nothing (S-51), even where a page was read correctly.
        if (!suspect && verified.length > 0) await deps.markVerified(verified);
      }

      await deps.finishRun(runId, {
        status: suspect ? "aborted_guard" : "succeeded",
        pagesFetched,
        candidatesFound,
        cardsFound: candidatesFound,
        requestsCreated,
        errors,
        error: suspect ? `Suspect run: ${suspect}` : null,
      });
      return {
        status: "completed",
        runId,
        pagesFetched,
        candidatesFound,
        requestsCreated,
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
