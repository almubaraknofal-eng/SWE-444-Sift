/**
 * What one finished crawl run means for the bank's published cards (SFT-73 S-51, SFT-79 S-20,
 * SFT-80 S-37). Plan before extraction and commit evidence with the run's successful closure:
 *
 * - The run-level guard first: a run that found 40% fewer card pages than the bank's last
 *   successful run is SUSPECT. Nothing is refreshed, no absence counts, the run is marked
 *   `aborted_guard` and the administrator is alerted. One broken crawl never archives anything.
 * - A published card whose page was found: its absence count resets. If the page's content hash
 *   equals the hash of the page the card was approved from, nothing changed: the card's
 *   verification date is refreshed to this check (S-20) and the page is not extracted again
 *   (S-49). A page with another hash is extracted, and recordExtraction (SFT-66) either queues a
 *   field change or finds no semantic difference, in which case the caller refreshes it too.
 * - A published card whose page was not found: its absence count goes up. At three in a row a
 *   withdrawal request is raised for an administrator (S-36). Nothing is archived automatically.
 * - Pages of the bank's draft or archived cards are not extracted: they are not new cards, and
 *   there is no published card to change. Every other page is extracted, marked as coming from a
 *   first crawl or a re-check (S-37).
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { cardPageKey, readWithdrawalPayload, type WithdrawalPayload } from "@sift/schema";
export type { WithdrawalPayload } from "@sift/schema";
import { discoveryIdentityUrl } from "./card-identity.js";
import { prisma } from "./client.js";
import { finishCrawlRun, type FinishCrawlRun } from "./crawl-runs.js";

export const ABSENCES_FOR_WITHDRAWAL = 3;

export interface FoundPage {
  url: string;
  /** Other URLs that led to the same page in this run (S-43). */
  duplicateUrls?: string[];
  /** sha256 of the page as fetched (contentHash in pending-requests.ts), or null if not fetched. */
  contentHash: string | null;
}

interface ReconcileInput {
  bankId: string;
  runId: string;
  found: FoundPage[];
}

export interface ReconcilePlan {
  skipKeys: Set<string>;
  origin: "first_crawl" | "recheck";
}

export interface ReconcileResult {
  status: "succeeded" | "failed" | "aborted_guard";
  error: string | null;
  requestsCreated: number;
  /** Present only when this call committed a successful reconciliation. */
  observations?: { refreshed: number; changed: number; absent: number; withdrawalRequests: number };
}

/** Whether a run's find count collapsed against the bank's last successful run. */
export function isCollapsed(found: number, lastSuccessful: number | null): boolean {
  if (lastSuccessful === null || lastSuccessful === 0) return false;
  return found * 5 <= lastSuccessful * 3;
}

/** The key a found page and a card's canonical URL are matched by: SFT-66's card identity URL. */
export function cardIdentityKey(url: string): string {
  try {
    return discoveryIdentityUrl(url) ?? cardPageKey(url);
  } catch {
    return url;
  }
}

async function matchBankPages(input: ReconcileInput, db: Prisma.TransactionClient) {
  const foundByKey = new Map(
    input.found.flatMap((page) =>
      [page.url, ...(page.duplicateUrls ?? [])].map((url) => [cardIdentityKey(url), page] as const),
    ),
  );
  const cards = await db.card.findMany({
    where: { bankId: input.bankId },
    select: {
      id: true,
      status: true,
      canonicalUrl: true,
      updatedAt: true,
      consecutiveAbsences: true,
      lastSeenAt: true,
      sourceId: true,
      source: { select: { url: true, contentHash: true } },
    },
  });
  const pageFor = (card: (typeof cards)[number]) =>
    foundByKey.get(cardIdentityKey(card.canonicalUrl));
  const unchangedPage = (card: (typeof cards)[number]) => {
    const page = pageFor(card);
    return Boolean(
      page?.contentHash && card.source.contentHash && page.contentHash === card.source.contentHash,
    );
  };
  return { cards, pageFor, unchangedPage };
}

function previousSuccessfulRun(db: Prisma.TransactionClient, bankId: string, startedAt: Date) {
  return db.crawlRun.findFirst({
    where: {
      bankId,
      status: "succeeded",
      startedAt: { lt: startedAt },
      finishedAt: { lte: startedAt },
    },
    orderBy: [{ startedAt: "desc" }, { id: "desc" }],
    select: { candidatesFound: true },
  });
}

/** Plan extraction without mutating published cards or queueing withdrawals. */
export async function planBankRun(
  input: ReconcileInput,
  db: PrismaClient = prisma,
): Promise<ReconcilePlan> {
  const run = await db.crawlRun.findUniqueOrThrow({
    where: { id: input.runId, bankId: input.bankId },
    select: { startedAt: true },
  });
  const { cards, unchangedPage } = await matchBankPages(input, db);
  const previous = await previousSuccessfulRun(db, input.bankId, run.startedAt);
  return {
    skipKeys: new Set(
      cards
        .filter((card) => card.status !== "published" || unchangedPage(card))
        .map((card) => cardIdentityKey(card.canonicalUrl)),
    ),
    origin: previous ? "recheck" : "first_crawl",
  };
}

/** Commit catalogue observations and run closure together, once per run. */
export async function reconcileBankRun(
  input: ReconcileInput & {
    stats: Omit<FinishCrawlRun, "status" | "error">;
    unchangedCardIds: readonly string[];
    coverageIssue?: string;
  },
  db: PrismaClient = prisma,
): Promise<ReconcileResult> {
  return db.$transaction(async (tx) => {
    const [run] = await tx.$queryRaw<
      Array<
        Omit<ReconcileResult, "status"> & {
          status: "running" | ReconcileResult["status"];
          startedAt: Date;
        }
      >
    >`
      SELECT status, error, requests_created AS "requestsCreated", started_at AS "startedAt"
      FROM crawl_run WHERE id = ${input.runId} AND bank_id = ${input.bankId} FOR UPDATE
    `;
    if (!run) throw new Error(`Crawl run ${input.runId} does not belong to bank ${input.bankId}`);
    if (run.status !== "running")
      return { status: run.status, error: run.error, requestsCreated: run.requestsCreated };

    const now = input.stats.now ?? new Date();
    const previous = await previousSuccessfulRun(tx, input.bankId, run.startedAt);
    const baseline = previous?.candidatesFound ?? null;
    let requestsCreated = input.stats.requestsCreated;
    const suspectReason =
      input.coverageIssue ??
      (isCollapsed(input.found.length, baseline)
        ? `found ${input.found.length} card page(s), last successful run found ${baseline}`
        : input.found.length === 0
          ? "no card pages to establish reliable coverage"
          : null);
    if (suspectReason) {
      const error = `Suspect run: ${suspectReason}`;
      await finishCrawlRun(
        input.runId,
        { ...input.stats, now, status: "aborted_guard", error },
        tx,
      );
      return { status: "aborted_guard", error, requestsCreated };
    }

    const { cards, pageFor, unchangedPage } = await matchBankPages(input, tx);
    const unchanged = new Set(input.unchangedCardIds);
    const observations = { refreshed: 0, changed: 0, absent: 0, withdrawalRequests: 0 };
    for (const card of cards) {
      if (card.status !== "published") continue;
      const where = { id: card.id, status: "published" as const, updatedAt: card.updatedAt };
      if (pageFor(card)) {
        const verified = unchangedPage(card) || unchanged.has(card.id);
        const { count } = await tx.card.updateMany({
          where,
          data: {
            consecutiveAbsences: 0,
            lastSeenAt: now,
            ...(verified ? { verifiedAt: now } : {}),
          },
        });
        observations[verified ? "refreshed" : "changed"] += count;
        continue;
      }
      // The first trustworthy positive run establishes a baseline. A zero-count
      // historical run cannot support negative evidence either.
      if (!baseline) continue;
      const absences = card.consecutiveAbsences + 1;
      const { count } = await tx.card.updateMany({
        where,
        data: { consecutiveAbsences: absences },
      });
      observations.absent += count;
      if (
        count &&
        absences >= ABSENCES_FOR_WITHDRAWAL &&
        (await raiseWithdrawal(
          tx,
          card,
          {
            bankId: input.bankId,
            runId: input.runId,
            startedAt: run.startedAt,
          },
          now,
          absences,
        ))
      ) {
        requestsCreated++;
        observations.withdrawalRequests++;
      }
    }
    await finishCrawlRun(
      input.runId,
      { ...input.stats, now, status: "succeeded", requestsCreated },
      tx,
    );
    return { status: "succeeded", error: null, requestsCreated, observations };
  });
}

async function raiseWithdrawal(
  tx: Prisma.TransactionClient,
  card: { id: string; sourceId: string; source: { url: string }; lastSeenAt: Date | null },
  input: { bankId: string; runId: string; startedAt: Date },
  now: Date,
  consecutiveAbsences: number,
): Promise<string | null> {
  const open = await tx.pendingRequest.findFirst({
    where: {
      cardId: card.id,
      kind: "withdrawal",
      status: { in: ["pending", "failed_validation"] },
    },
    select: { id: true },
  });
  if (open) return null;
  // Absences only count on runs that were not suspect, so the misses are this run and the
  // bank's latest successful runs before it.
  const earlier = await tx.crawlRun.findMany({
    where: {
      bankId: input.bankId,
      status: "succeeded",
      startedAt: { lt: input.startedAt },
      finishedAt: { lte: input.startedAt },
    },
    orderBy: [{ startedAt: "desc" }, { id: "desc" }],
    take: ABSENCES_FOR_WITHDRAWAL - 1,
    select: { id: true },
  });
  const payload: WithdrawalPayload = {
    version: 1,
    kind: "withdrawal",
    missedRunIds: [input.runId, ...earlier.map((r) => r.id)],
    lastSourceUrl: card.source.url,
    lastSeenAt: card.lastSeenAt?.toISOString() ?? null,
    consecutiveAbsences,
  };
  const request = await tx.pendingRequest.create({
    data: {
      kind: "withdrawal",
      status: "pending",
      bankId: input.bankId,
      cardId: card.id,
      crawlRunId: input.runId,
      sourceId: card.sourceId,
      payload: payload as unknown as Prisma.InputJsonValue,
      createdAt: now,
    },
  });
  return request.id;
}

/** Approve a withdrawal (S-36): the card is archived and leaves the public catalogue. */
export async function approveWithdrawal(
  requestId: string,
  reviewer: { userId: string; now?: Date },
  db: PrismaClient = prisma,
): Promise<boolean> {
  const now = reviewer.now ?? new Date();
  return db.$transaction(async (tx) => {
    const request = await tx.pendingRequest.findFirst({
      where: { id: requestId, kind: "withdrawal", status: "pending" },
      select: { cardId: true },
    });
    if (!request?.cardId) return false;
    await tx.card.update({
      where: { id: request.cardId },
      data: { status: "archived", archivedAt: now },
    });
    await tx.pendingRequest.update({
      where: { id: requestId },
      data: { status: "approved", reviewedById: reviewer.userId, reviewedAt: now },
    });
    return true;
  });
}

/**
 * Reject a withdrawal (S-36): the card stays published and its absence count resets. Its
 * verification date is NOT refreshed: nobody checked it.
 */
export async function rejectWithdrawal(
  requestId: string,
  reviewer: { userId: string; reason: string; now?: Date },
  db: PrismaClient = prisma,
): Promise<boolean> {
  const reason = reviewer.reason.trim();
  if (!reason) return false;
  const now = reviewer.now ?? new Date();
  return db.$transaction(async (tx) => {
    const request = await tx.pendingRequest.findFirst({
      where: { id: requestId, kind: "withdrawal", status: "pending" },
      select: { cardId: true },
    });
    if (!request?.cardId) return false;
    await tx.card.update({ where: { id: request.cardId }, data: { consecutiveAbsences: 0 } });
    await tx.pendingRequest.update({
      where: { id: requestId },
      data: {
        status: "rejected",
        reviewedById: reviewer.userId,
        reviewedAt: now,
        reviewNote: reason.slice(0, 2000),
      },
    });
    return true;
  });
}

/** A withdrawal request for the review screen: the card, the missed runs, the last source. */
export async function findWithdrawalRequest(id: string, db: PrismaClient = prisma) {
  const request = await db.pendingRequest.findFirst({
    where: { id, kind: "withdrawal" },
    select: {
      id: true,
      status: true,
      createdAt: true,
      reviewNote: true,
      payload: true,
      bankId: true,
      crawlRunId: true,
      source: { select: { url: true } },
      bank: { select: { nameAr: true, nameEn: true } },
      card: {
        select: {
          id: true,
          status: true,
          verifiedAt: true,
          consecutiveAbsences: true,
          translations: { select: { locale: true, name: true } },
          source: { select: { url: true } },
        },
      },
    },
  });
  if (!request?.card) return null;
  const payload = readWithdrawalPayload(request.payload, {
    crawlRunId: request.crawlRunId,
    sourceUrl: request.source.url,
  });
  if (!payload) return null;
  const runs = await db.crawlRun.findMany({
    where: { bankId: request.bankId, id: { in: payload.missedRunIds } },
    orderBy: { startedAt: "desc" },
    select: {
      id: true,
      startedAt: true,
      finishedAt: true,
      status: true,
      pagesFetched: true,
      candidatesFound: true,
    },
  });
  return { ...request, card: request.card, payload, runs };
}

export type WithdrawalRequestDetail = NonNullable<
  Awaited<ReturnType<typeof findWithdrawalRequest>>
>;
