/**
 * What one finished crawl run means for the bank's published cards (SFT-73 S-51, SFT-79 S-20,
 * SFT-80 S-37). Run after discovery, before extraction:
 *
 * - The run-level guard first: a run that found 40% fewer card pages than the bank's last
 *   successful run is SUSPECT. Nothing is refreshed, no absence counts, the run is marked
 *   `aborted_guard` and the administrator is alerted. One broken crawl never archives anything.
 * - A published card whose page was found: its absence count resets. If the page's content hash
 *   equals the hash of the page the card was approved from, nothing changed and the card's
 *   verification date is refreshed to this check (S-20). A changed page is reported, not applied.
 * - A published card whose page was not found: its absence count goes up. At three in a row a
 *   withdrawal request is raised for an administrator (S-36). Nothing is archived automatically.
 * - Pages that match no card are new: only those are extracted into new-card requests, marked as
 *   coming from a first crawl or a re-check (S-37).
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { cardPageKey } from "@sift/schema";
import { prisma } from "./client.js";

export const ABSENCES_FOR_WITHDRAWAL = 3;
/** A run finding fewer than this share of the last successful run's pages is suspect. */
export const COLLAPSE_THRESHOLD = 0.6;

export interface FoundPage {
  url: string;
  /** sha256 of the page as fetched (contentHash in pending-requests.ts), or null if not fetched. */
  contentHash: string | null;
}

export interface WithdrawalPayload {
  version: 1;
  kind: "withdrawal";
  /** The runs that missed the card, newest first. */
  missedRunIds: string[];
  lastSourceUrl: string;
}

export type ReconcileResult =
  | {
      suspect: true;
      reason: string;
      /** Keys of the bank's cards, so the caller still does not re-queue them as new. */
      knownKeys: Set<string>;
      origin: "first_crawl" | "recheck";
    }
  | {
      suspect: false;
      knownKeys: Set<string>;
      origin: "first_crawl" | "recheck";
      refreshed: string[];
      changed: string[];
      absent: string[];
      withdrawalRequests: string[];
    };

/** Whether a run's find count collapsed against the bank's last successful run. */
export function isCollapsed(found: number, lastSuccessful: number | null): boolean {
  if (lastSuccessful === null || lastSuccessful === 0) return false;
  return found < lastSuccessful * COLLAPSE_THRESHOLD;
}

export async function reconcileBankRun(
  input: { bankId: string; runId: string; found: FoundPage[]; now?: Date },
  db: PrismaClient = prisma,
): Promise<ReconcileResult> {
  const now = input.now ?? new Date();
  const foundByKey = new Map(input.found.map((page) => [cardPageKey(page.url), page]));
  const cards = await db.card.findMany({
    where: { bankId: input.bankId },
    select: {
      id: true,
      status: true,
      canonicalUrl: true,
      consecutiveAbsences: true,
      source: { select: { url: true, contentHash: true } },
    },
  });
  const keyOf = (url: string) => {
    try {
      return cardPageKey(url);
    } catch {
      return url;
    }
  };
  // Every card the bank has, in any status, is known: a draft or archived card is not "new".
  const knownKeys = new Set(cards.map((card) => keyOf(card.canonicalUrl)));
  const lastSuccessful = await db.crawlRun.findFirst({
    where: { bankId: input.bankId, status: "succeeded", id: { not: input.runId } },
    orderBy: { startedAt: "desc" },
    select: { candidatesFound: true },
  });
  const origin = lastSuccessful ? "recheck" : "first_crawl";

  if (isCollapsed(input.found.length, lastSuccessful?.candidatesFound ?? null)) {
    return {
      suspect: true,
      reason: `found ${input.found.length} card page(s), last successful run found ${lastSuccessful?.candidatesFound}`,
      knownKeys,
      origin,
    };
  }

  const refreshed: string[] = [];
  const changed: string[] = [];
  const absent: string[] = [];
  const withdrawalRequests: string[] = [];
  await db.$transaction(async (tx) => {
    for (const card of cards.filter((c) => c.status === "published")) {
      const page = foundByKey.get(keyOf(card.canonicalUrl));
      if (page) {
        const unchanged =
          page.contentHash !== null &&
          card.source.contentHash !== null &&
          page.contentHash === card.source.contentHash;
        await tx.card.update({
          where: { id: card.id },
          data: {
            consecutiveAbsences: 0,
            lastSeenAt: now,
            ...(unchanged ? { verifiedAt: now } : {}),
          },
        });
        (unchanged ? refreshed : changed).push(card.id);
        continue;
      }
      const absences = card.consecutiveAbsences + 1;
      await tx.card.update({ where: { id: card.id }, data: { consecutiveAbsences: absences } });
      absent.push(card.id);
      if (absences >= ABSENCES_FOR_WITHDRAWAL) {
        const id = await raiseWithdrawal(tx, card, input, now);
        if (id) withdrawalRequests.push(id);
      }
    }
  });
  return { suspect: false, knownKeys, origin, refreshed, changed, absent, withdrawalRequests };
}

async function raiseWithdrawal(
  tx: Prisma.TransactionClient,
  card: { id: string; source: { url: string } },
  input: { bankId: string; runId: string },
  now: Date,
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
  const cardRow = await tx.card.findUniqueOrThrow({
    where: { id: card.id },
    select: { sourceId: true },
  });
  // Absences only count on runs that were not suspect, so the misses are this run and the
  // bank's latest successful runs before it.
  const earlier = await tx.crawlRun.findMany({
    where: { bankId: input.bankId, status: "succeeded", id: { not: input.runId } },
    orderBy: { startedAt: "desc" },
    take: ABSENCES_FOR_WITHDRAWAL - 1,
    select: { id: true },
  });
  const payload: WithdrawalPayload = {
    version: 1,
    kind: "withdrawal",
    missedRunIds: [input.runId, ...earlier.map((r) => r.id)],
    lastSourceUrl: card.source.url,
  };
  const request = await tx.pendingRequest.create({
    data: {
      kind: "withdrawal",
      status: "pending",
      bankId: input.bankId,
      cardId: card.id,
      crawlRunId: input.runId,
      sourceId: cardRow.sourceId,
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
  const payload = request.payload as unknown as WithdrawalPayload;
  const runs = await db.crawlRun.findMany({
    where: { id: { in: payload.missedRunIds ?? [] } },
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
