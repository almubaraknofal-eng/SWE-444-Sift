import type { PrismaClient } from "@prisma/client";
import {
  classifyCardIdentity,
  discoveryIdentityUrl,
  findBankCardIdentities,
} from "./card-identity.js";
import { prisma } from "./client.js";
import { finishCrawlRun, type FinishCrawlRun } from "./crawl-runs.js";

const ABSENCES_REQUIRED = 3;

export interface CrawlPresence {
  /** Candidate URLs, including aliases observed in this run. */
  foundUrls: readonly string[];
  /** Exact identities whose absence the crawl could not establish. */
  uncertainUrls: readonly string[];
  /** The primary crawl's host scope and robots policy. */
  coversUrl: (url: string) => boolean;
  /** Why the primary discovery coverage was incomplete, if known. */
  incompleteReason?: string;
}

type CompletedRun = Omit<FinishCrawlRun, "status" | "error">;

/** Close an assessed run and apply its presence evidence atomically, once per run. */
export async function completeCrawlWithWithdrawalGuard(
  runId: string,
  result: CompletedRun,
  presence: CrawlPresence,
  db: PrismaClient = prisma,
): Promise<{ status: "succeeded" | "aborted_guard" | "failed"; requestsCreated: number }> {
  return db.$transaction(async (tx) => {
    const [run] = await tx.$queryRaw<
      {
        bankId: string;
        startedAt: Date;
        status: "running" | "succeeded" | "aborted_guard" | "failed";
        requestsCreated: number;
      }[]
    >`
      SELECT bank_id AS "bankId", started_at AS "startedAt", status,
             requests_created AS "requestsCreated"
      FROM crawl_run WHERE id = ${runId} FOR UPDATE
    `;
    if (!run) throw new Error(`Crawl run ${runId} does not exist`);
    if (run.status !== "running")
      return { status: run.status, requestsCreated: run.requestsCreated };

    const previous = await tx.crawlRun.findFirst({
      where: {
        bankId: run.bankId,
        status: "succeeded",
        startedAt: { lt: run.startedAt },
        finishedAt: { lte: run.startedAt },
      },
      orderBy: [{ startedAt: "desc" }, { id: "desc" }],
      select: { cardsFound: true },
    });
    const baseline = previous?.cardsFound ?? 0;
    // Exact inclusive 40% boundary, without floating-point division or a zero denominator.
    const collapse = baseline > 0 && result.cardsFound * 5 <= baseline * 3;
    const reason = collapse
      ? `Found ${result.cardsFound} cards, down from ${baseline} in the previous successful run (drop of at least 40%). Absences were not evaluated.`
      : presence.incompleteReason ||
        (result.cardsFound === 0
          ? "No card candidates to establish reliable coverage."
          : undefined);
    if (reason) {
      await finishCrawlRun(runId, { ...result, status: "aborted_guard", error: reason }, tx);
      return { status: "aborted_guard", requestsCreated: result.requestsCreated };
    }

    const cards = await findBankCardIdentities(tx, run.bankId);
    const present = new Set<string>();
    for (const url of presence.foundUrls) {
      const match = classifyCardIdentity(cards, discoveryIdentityUrl(url));
      if (match.identity === "potential_change") present.add(match.matchedCardId);
    }
    const uncertain = new Set(presence.uncertainUrls.map(discoveryIdentityUrl));
    const pendingMoves = await tx.cardUrlMatch.findMany({
      where: { confirmedAt: null, card: { bankId: run.bankId, status: "published" } },
      select: { cardId: true, previousUrl: true, cardVersion: true },
    });
    const currentCards = new Map(cards.map((card) => [card.id, card]));
    const protectedIds = new Set(
      pendingMoves
        .filter((move) => {
          const card = currentCards.get(move.cardId);
          return (
            card?.canonicalUrl === move.previousUrl &&
            card.updatedAt.getTime() === move.cardVersion.getTime()
          );
        })
        .map((move) => move.cardId),
    );

    const now = result.now ?? new Date();
    let requestsCreated = result.requestsCreated;
    for (const card of cards) {
      if (card.status !== "published" || (card.publishedAt ?? card.createdAt) > run.startedAt)
        continue;
      const current = {
        id: card.id,
        bankId: run.bankId,
        status: "published" as const,
        canonicalUrl: card.canonicalUrl,
        updatedAt: card.updatedAt,
      };
      if (present.has(card.id)) {
        await tx.card.updateMany({
          where: current,
          // Observation metadata does not invalidate SFT-66 URL proposals for this card version.
          data: { consecutiveAbsences: 0, lastSeenAt: now, updatedAt: card.updatedAt },
        });
        continue;
      }
      const url = discoveryIdentityUrl(card.canonicalUrl);
      if (
        !baseline ||
        !url ||
        !presence.coversUrl(url) ||
        uncertain.has(url) ||
        protectedIds.has(card.id)
      )
        continue;
      const identity = classifyCardIdentity(cards, url);
      if (identity.identity !== "potential_change" || identity.matchedCardId !== card.id) continue;

      const { count } = await tx.card.updateMany({
        where: current,
        data: { consecutiveAbsences: { increment: 1 }, updatedAt: card.updatedAt },
      });
      if (!count || card.consecutiveAbsences !== ABSENCES_REQUIRED - 1) continue;
      const waiting = await tx.pendingRequest.findFirst({
        where: {
          cardId: card.id,
          kind: "withdrawal",
          status: { in: ["pending", "failed_validation"] },
        },
        select: { id: true },
      });
      if (waiting) continue;
      await tx.pendingRequest.create({
        data: {
          kind: "withdrawal",
          status: "pending",
          bankId: run.bankId,
          cardId: card.id,
          crawlRunId: runId,
          sourceId: card.sourceId,
          payload: {
            reason: "Card not found in 3 consecutive crawl runs.",
            consecutiveAbsences: ABSENCES_REQUIRED,
            lastSeenAt: card.lastSeenAt?.toISOString() ?? null,
          },
          createdAt: now,
        },
      });
      requestsCreated++;
    }
    await finishCrawlRun(runId, { ...result, now, status: "succeeded", requestsCreated }, tx);
    return { status: "succeeded", requestsCreated };
  });
}
