/**
 * Pending requests: everything the pipeline finds waits here for an administrator (S-45, S-46,
 * S-30, S-32). Nothing in this file publishes a card. Public queries only ever read
 * `card.status = 'published'` (catalogue.ts), and a pending request is not a card at all.
 */
import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import {
  diffDrafts,
  changeSignature,
  newChangeReview,
  readChangeReview,
  readPendingPayload,
  type PendingPayload,
  type ReviewState,
} from "@sift/schema";
import {
  classifyCardIdentity,
  discoveryIdentityUrl,
  findBankCardIdentities,
} from "./card-identity.js";
import { prisma } from "./client.js";
import { readPublishedDraft } from "./published-draft.js";

type Db = PrismaClient | Prisma.TransactionClient;

export function contentHash(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export interface RecordExtractionInput {
  bankId: string;
  crawlRunId: string | null;
  /** The card page's URL, as fetched. */
  url: string;
  /** The fetched page's text: hashed to tell a changed page from the same page (S-30). */
  pageContent: string;
  payload: PendingPayload;
  /** Problems, when the extraction failed validation (S-45). */
  validationErrors: string[] | null;
  now?: Date;
}

export type RecordExtractionResult =
  | { recorded: true; id: string; status: "pending" | "failed_validation" }
  /** Already waiting for review, or rejected before with exactly the same page content. */
  | { recorded: false; reason: "already_pending" | "rejected_unchanged"; id: string }
  | { recorded: false; reason: "unchanged"; cardId: string }
  | { recorded: false; reason: "identity_conflict" };

/**
 * Store one extraction as a pending request (S-46), or as a failed one routed to manual review
 * (S-45): a failed draft is never stored as a normal draft. The page is recorded as a source
 * with a hash of its content.
 *
 * - A URL that already has a request waiting is not queued twice.
 * - A URL whose request was rejected is not queued again while its content is unchanged
 *   (S-30: a rejected request does not reappear on the next run). A changed page is queued.
 */
export async function recordExtraction(
  input: RecordExtractionInput,
  db: PrismaClient = prisma,
): Promise<RecordExtractionResult> {
  const hash = contentHash(input.pageContent);
  const now = input.now ?? new Date();
  return db.$transaction(async (tx) => {
    // Serialize extraction routing within the same bank so retries cannot queue the same card twice.
    await tx.$queryRaw`SELECT id FROM bank WHERE id = ${input.bankId} FOR NO KEY UPDATE`;
    const canonical = discoveryIdentityUrl(input.url);
    const identity = classifyCardIdentity(
      await findBankCardIdentities(tx, input.bankId),
      canonical,
    );
    if (identity.identity === "unresolved") return { recorded: false, reason: "identity_conflict" };
    const cardId = identity.identity === "potential_change" ? identity.matchedCardId : null;
    const kind = cardId ? "field_change" : "new_card";
    const draft = input.validationErrors ? null : input.payload.draft;
    let payload = input.payload;
    if (cardId && draft) {
      const published = await readPublishedDraft(tx, cardId, draft.language);
      if (!diffDrafts(published, draft).length)
        return { recorded: false, reason: "unchanged", cardId };
      const review = newChangeReview(published, draft);
      // A partially approved request can contain rejected fields too. Do not re-raise those
      // proposals until the source content changes, just as for an entirely rejected request.
      const history = await tx.pendingRequest.findMany({
        where: {
          bankId: input.bankId,
          cardId,
          kind: "field_change",
          status: { in: ["approved", "rejected"] },
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: {
          id: true,
          status: true,
          payload: true,
          source: { select: { contentHash: true } },
        },
      });
      // A source reverting to an older version is still a new source change. Only the
      // current consecutive revision's decisions suppress proposals, not all past hashes.
      const boundary = history.findIndex((previous) => previous.source.contentHash !== hash);
      const sameRevision = boundary < 0 ? history : history.slice(0, boundary);
      const rejected = new Set<string>();
      for (const previous of sameRevision) {
        const state = readChangeReview(readPendingPayload(previous.payload)?.changeReview);
        if (!state && previous.status === "rejected")
          return { recorded: false, reason: "rejected_unchanged", id: previous.id };
        for (const change of state?.changes ?? [])
          if (state?.decisions[change.field]?.decision === "rejected")
            rejected.add(changeSignature(change));
      }
      review.changes = review.changes.filter((change) => !rejected.has(changeSignature(change)));
      if (!review.changes.length && sameRevision[0])
        return { recorded: false, reason: "rejected_unchanged", id: sameRevision[0].id };
      payload = { ...input.payload, changeReview: review };
    }

    const earlier = await tx.pendingRequest.findMany({
      where: {
        bankId: input.bankId,
        kind,
        ...(cardId ? { cardId } : { source: { url: input.url } }),
        status: { in: ["pending", "failed_validation", "rejected"] },
      },
      orderBy: { createdAt: "desc" },
      select: { id: true, status: true, source: { select: { contentHash: true } } },
    });
    const waiting = earlier.find((r) => r.status !== "rejected");
    if (waiting) return { recorded: false, reason: "already_pending", id: waiting.id } as const;
    const rejected = earlier.find((r) => r.status === "rejected");
    if (rejected && rejected.source.contentHash === hash && (kind !== "field_change" || !draft))
      return { recorded: false, reason: "rejected_unchanged", id: rejected.id } as const;

    const source = await tx.source.create({
      data: {
        bankId: input.bankId,
        url: input.url,
        sourceType: new URL(input.url).pathname.toLowerCase().endsWith(".pdf") ? "pdf" : "html",
        fetchedAt: now,
        contentHash: hash,
      },
    });
    const status = input.validationErrors ? "failed_validation" : "pending";
    const request = await tx.pendingRequest.create({
      data: {
        kind,
        cardId,
        status,
        bankId: input.bankId,
        crawlRunId: input.crawlRunId,
        sourceId: source.id,
        payload: payload as unknown as Prisma.InputJsonValue,
        validationErrors: input.validationErrors ?? undefined,
        createdAt: now,
      },
    });
    return { recorded: true, id: request.id, status } as const;
  });
}

export type QueueOrder = "oldest" | "newest";

/**
 * The review queue (S-46): requests waiting for an administrator, failed extractions included,
 * with their source URL, extraction time and originating crawl run. Filter by bank; sort by age.
 */
export async function listPendingRequests(
  options: { bankId?: string; order?: QueueOrder } = {},
  db: Db = prisma,
) {
  const rows = await db.pendingRequest.findMany({
    where: {
      status: { in: ["pending", "failed_validation"] },
      ...(options.bankId ? { bankId: options.bankId } : {}),
    },
    orderBy: [{ createdAt: options.order === "newest" ? "desc" : "asc" }, { id: "asc" }],
    select: {
      id: true,
      kind: true,
      status: true,
      createdAt: true,
      payload: true,
      bank: { select: { id: true, nameAr: true, nameEn: true } },
      source: { select: { url: true } },
      crawlRun: { select: { id: true, startedAt: true, trigger: true } },
      card: { select: { translations: { select: { locale: true, name: true } } } },
    },
  });
  return rows.map(({ payload, card, ...row }) => {
    const data = readPendingPayload(payload);
    return {
      ...row,
      /** For change and withdrawal requests: the card's current names. */
      cardNames: {
        ar: card?.translations.find((t) => t.locale === "ar")?.name ?? null,
        en: card?.translations.find((t) => t.locale === "en")?.name ?? null,
      },
      origin: data?.origin ?? null,
      extractedAt: data ? new Date(data.extractedAt) : row.createdAt,
      language: data?.language ?? null,
      name: data?.draft?.name ?? data?.salvaged?.name ?? null,
      missingFields: data?.missingFields ?? [],
      reviewStarted: Boolean(data?.review && Object.keys(data.review).length > 0),
    };
  });
}

export type PendingQueueRow = Awaited<ReturnType<typeof listPendingRequests>>[number];

/** One request, for the review screen. */
export async function findPendingRequest(id: string, db: Db = prisma) {
  const row = await db.pendingRequest.findUnique({
    where: { id },
    select: {
      id: true,
      kind: true,
      status: true,
      createdAt: true,
      payload: true,
      validationErrors: true,
      reviewedAt: true,
      reviewNote: true,
      cardId: true,
      bankId: true,
      bank: { select: { nameAr: true, nameEn: true } },
      source: { select: { id: true, url: true, fetchedAt: true } },
      crawlRun: { select: { id: true, startedAt: true, trigger: true } },
    },
  });
  if (!row) return null;
  const payload = readPendingPayload(row.payload);
  if (!payload) return null;
  return {
    ...row,
    payload,
    validationErrors: Array.isArray(row.validationErrors) ? row.validationErrors.map(String) : [],
  };
}

export type PendingRequestDetail = NonNullable<Awaited<ReturnType<typeof findPendingRequest>>>;

const OPEN = { in: ["pending", "failed_validation"] as ("pending" | "failed_validation")[] };

/** Save the administrator's decisions so far (S-30: progress is kept). Only on open requests. */
export async function saveReviewProgress(
  id: string,
  review: ReviewState,
  db: PrismaClient = prisma,
): Promise<boolean> {
  return db.$transaction(async (tx) => {
    const row = await tx.pendingRequest.findFirst({
      where: { id, status: OPEN },
      select: { payload: true },
    });
    const payload = row && readPendingPayload(row.payload);
    if (!payload) return false;
    await tx.pendingRequest.update({
      where: { id },
      data: { payload: { ...payload, review } as unknown as Prisma.InputJsonValue },
    });
    return true;
  });
}

/** Reject the whole request with a reason (S-30). It leaves the queue for good. */
export async function rejectPendingRequest(
  id: string,
  reviewer: { userId: string; reason: string; now?: Date },
  db: Db = prisma,
): Promise<boolean> {
  const reason = reviewer.reason.trim();
  if (!reason) return false;
  const { count } = await db.pendingRequest.updateMany({
    where: { id, status: OPEN },
    data: {
      status: "rejected",
      reviewedById: reviewer.userId,
      reviewedAt: reviewer.now ?? new Date(),
      reviewNote: reason.slice(0, 2000),
    },
  });
  return count === 1;
}

/**
 * Mark a request approved once its card exists (S-31). Call inside the transaction that saved
 * the card, so the card and the approval stand or fall together.
 */
export async function markPendingRequestApproved(
  tx: Prisma.TransactionClient,
  id: string,
  approval: { userId: string; cardId: string; now: Date },
): Promise<void> {
  const { count } = await tx.pendingRequest.updateMany({
    where: { id, status: OPEN },
    data: {
      status: "approved",
      cardId: approval.cardId,
      reviewedById: approval.userId,
      reviewedAt: approval.now,
    },
  });
  if (count !== 1) throw new PendingRequestClosed(id);
}

export class PendingRequestClosed extends Error {
  constructor(id: string) {
    super(`Pending request ${id} is no longer open`);
    this.name = "PendingRequestClosed";
  }
}
