/**
 * One bank's crawl, end to end (SFT-70 S-48): the seam between the scheduler and the pipeline.
 *
 *   open a CrawlRun (refused if one is already running for the bank)
 *   → crawl the bank's entry URLs politely (SFT-49), rendering shells in Chromium (SFT-51)
 *   → discover card pages (SFT-50) and store the discovery trail
 *   → fetch candidates the crawl did not reach (sitemap finds), one per canonical URL (S-43)
 *   → plan which pages need extraction against the bank's current cards
 *   → extract every other page into a pending request: a new card, or a change to a published
 *     card (S-44/S-45/S-46/S-37, SFT-66), when configured; a published card whose re-read page
 *     says the same thing is verified (S-20)
 *   → close the run atomically with verification, absences, and withdrawal requests (S-51, S-20)
 *
 * Nothing here publishes anything: every card waits for an administrator.
 */
import type {
  CrawlRunStatus,
  FinishCrawlRun,
  FoundPage,
  Locale,
  ReconcilePlan,
  ReconcileResult,
} from "@sift/db";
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

function coverageProblem(crawl: CrawlResult, followUp = false): string | undefined {
  if (crawl.status === "robots_unavailable" || !crawl.robots) return "robots.txt could not be read";
  if (crawl.pageCapHit || (!followUp && crawl.depthCapHit))
    return crawl.pageCapHit ? "crawl reached its page cap" : "crawl reached its depth cap";
  const blocked = crawl.events.find(
    ({ type, limit, linked }) =>
      type === "error" ||
      type === "render_timeout" ||
      (type === "excluded" && !(followUp && linked)) ||
      (type === "cap" && !(followUp && limit === "depth")),
  );
  if (blocked) return `${blocked.detail} at ${blocked.url}`;
  if (!crawl.pages.some((page) => page.depth === 0)) return "no entry page was fetched";
  return undefined;
}

export interface BankCrawlerDeps {
  startRun: (
    bankId: string,
    trigger: "scheduled" | "manual",
  ) => Promise<{ started: true; runId: string } | { started: false; reason: string }>;
  finishRun: (runId: string, result: FinishCrawlRun & { status: "failed" }) => Promise<void>;
  crawl: (options: CrawlOptions) => Promise<CrawlResult>;
  saveDiscovery: (runId: string, decisions: DiscoveryRecord[]) => Promise<unknown>;
  /** Null while extraction is not configured: candidates are discovered and recorded only. */
  extractor: Extractor | null;
  plan: (input: { bankId: string; runId: string; found: FoundPage[] }) => Promise<ReconcilePlan>;
  /** Commit the final run status and its catalogue observations together. */
  reconcile: (input: {
    bankId: string;
    runId: string;
    found: FoundPage[];
    stats: Omit<FinishCrawlRun, "status" | "error">;
    unchangedCardIds: readonly string[];
    coverageIssue?: string;
  }) => Promise<ReconcileResult>;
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
      let coverageIssue = coverageProblem(crawl);
      const hostname = new URL(entryUrls[0] as string).hostname;
      const discovery: DiscoveryResult = await discoverCardPages(crawl, {
        hostname,
        classifier: deps.classifier,
      });
      if (discovery.blockedSitemapCandidate)
        coverageIssue ??= `robots.txt excluded a sitemap candidate at ${discovery.blockedSitemapCandidate}`;
      if (discovery.classifierPending)
        coverageIssue ??= "card-page classifications are still pending";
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
        coverageIssue ??= coverageProblem(extra, true);
        const fetched = new Map(extra.pages.map((p) => [pageKey(p.url), p.html]));
        for (const c of inScope) c.html ??= fetched.get(pageKey(c.url)) ?? null;
      }
      const unfetched = candidates.find((candidate) => candidate.html === null);
      if (unfetched) coverageIssue ??= `candidate page was not fetched at ${unfetched.url}`;

      // What this run means for the bank's published cards (S-51, S-20), and which pages are new.
      const evidence = {
        bankId: bank.id,
        runId,
        found: candidates.map((c) => ({
          url: c.url,
          duplicateUrls: c.duplicateUrls,
          contentHash: c.html === null ? null : sha256(c.html),
        })),
      };
      const planned = await deps.plan(evidence);
      const verified: string[] = [];

      if (deps.extractor) {
        // A candidate can stand for several URLs of one page (S-43): skip it if any is a skip key.
        const toExtract = inScope.filter(
          (c) =>
            ![c.url, ...c.duplicateUrls].some((u) => planned.skipKeys.has(deps.identityKey(u))),
        );
        for (const candidate of toExtract) {
          signal.throwIfAborted();
          if (candidate.html === null) continue; // its fetch error is already recorded
          try {
            const created = await deps.record(
              {
                url: candidate.url,
                html: candidate.html,
                duplicateUrls: candidate.duplicateUrls,
                origin: planned.origin,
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
      }

      const closing = renderer;
      renderer = undefined;
      await closing?.close();
      signal.throwIfAborted();
      const reconciled = await deps.reconcile({
        ...evidence,
        stats: {
          pagesFetched,
          candidatesFound,
          cardsFound: candidatesFound,
          requestsCreated,
          errors,
        },
        unchangedCardIds: verified,
        coverageIssue,
      });
      if (reconciled.status === "failed")
        return { status: "skipped", reason: "run already failed" };
      if (reconciled.status === "aborted_guard") {
        runLog.error("Suspect run: nothing refreshed or counted as absent", {
          event: "run.suspect",
          reason: reconciled.error,
        });
      }
      if (reconciled.observations) {
        runLog.info("Published cards reconciled", {
          event: "cards.reconciled",
          ...reconciled.observations,
        });
      }
      return {
        status: "completed",
        runId,
        pagesFetched,
        candidatesFound,
        requestsCreated: reconciled.requestsCreated,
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
