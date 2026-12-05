import type { DiscoveryDecision, DiscoveryStage, Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "./client.js";
import {
  classifyCardIdentity,
  discoveryIdentityUrl,
  findBankCardIdentities,
} from "./card-identity.js";

/** One discovery decision, as apps/ingest's discoverCardPages returns it in `decisions`. */
export interface DiscoveryCandidateInput {
  url: string;
  stage: DiscoveryStage;
  decision: DiscoveryDecision;
  reason: string;
  confidence?: number;
  classifier?: string;
  foundOn: string;
  linkText?: string;
  /** Verified English product name when available. Link text alone is not a product name. */
  cardName?: string;
}

type Db = PrismaClient | Prisma.TransactionClient;

/**
 * Store the full discovery audit trail of one crawl run: candidates, rejections and pending URLs,
 * each with the stage that found it. Saving a run again replaces its trail. Atomic.
 */
export async function saveDiscoveryCandidates(
  crawlRunId: string,
  records: readonly DiscoveryCandidateInput[],
  db: Db = prisma,
): Promise<number> {
  const write = async (tx: Prisma.TransactionClient) => {
    // Deleting and rebuilding the same run's trail must serialize across retries.
    const [run] = await tx.$queryRaw<{ bankId: string }[]>`
      SELECT bank_id AS "bankId" FROM crawl_run WHERE id = ${crawlRunId} FOR UPDATE
    `;
    if (!run) throw new Error("Crawl run not found");
    const cards = records.some((record) => record.decision === "candidate")
      ? await findBankCardIdentities(tx, run.bankId)
      : [];
    const proposals: Prisma.CardUrlMatchCreateManyInput[] = [];
    const data = records.map((record) => {
      const result =
        record.decision === "candidate"
          ? classifyCardIdentity(cards, discoveryIdentityUrl(record.url), record.cardName)
          : null;
      if (result?.identity === "possible_match") {
        for (const card of result.matches) {
          proposals.push({
            cardId: card.id,
            previousUrl: card.canonicalUrl,
            proposedUrl: result.proposedUrl,
            cardVersion: card.updatedAt,
          });
        }
      }
      return {
        crawlRunId,
        url: record.url,
        stage: record.stage,
        decision: record.decision,
        reason: record.reason,
        confidence: record.confidence ?? null,
        classifier: record.classifier ?? null,
        foundOn: record.foundOn,
        linkText: record.linkText ?? null,
        identity: result?.identity ?? null,
        matchedCardId: result?.identity === "potential_change" ? result.matchedCardId : null,
      };
    });
    await tx.discoveryCandidate.deleteMany({ where: { crawlRunId } });
    const { count } = await tx.discoveryCandidate.createMany({ data });
    if (proposals.length)
      await tx.cardUrlMatch.createMany({ data: proposals, skipDuplicates: true });
    return count;
  };
  // A transaction client has no $transaction of its own: write inside the caller's transaction.
  const client = db as Partial<PrismaClient>;
  return typeof client.$transaction === "function"
    ? (db as PrismaClient).$transaction(write)
    : write(db as Prisma.TransactionClient);
}

/**
 * A run's discovery trail for an administrator: sitemap, then heuristic, then ai (the enum's
 * order), then by URL. Pass `decision` to see only candidates, rejections or pending URLs.
 */
export function findDiscoveryCandidates(
  crawlRunId: string,
  options: { decision?: DiscoveryDecision } = {},
  db: Db = prisma,
) {
  return db.discoveryCandidate.findMany({
    where: { crawlRunId, ...(options.decision ? { decision: options.decision } : {}) },
    orderBy: [{ stage: "asc" }, { url: "asc" }],
    select: {
      url: true,
      stage: true,
      decision: true,
      reason: true,
      confidence: true,
      classifier: true,
      foundOn: true,
      linkText: true,
      identity: true,
      matchedCardId: true,
      createdAt: true,
    },
  });
}

export type DiscoveryCandidateRow = Awaited<ReturnType<typeof findDiscoveryCandidates>>[number];
