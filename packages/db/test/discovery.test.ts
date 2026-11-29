/**
 * SFT-50: a discovery run's trail is persisted and readable per crawl run.
 * Needs a migrated PostgreSQL (CI's throwaway database); skipped without DATABASE_URL.
 * Every write happens in a transaction that is rolled back.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Prisma, PrismaClient } from "@prisma/client";
import {
  findDiscoveryCandidates,
  saveDiscoveryCandidates,
  type DiscoveryCandidateInput,
} from "../src/discovery.js";

class Rollback extends Error {}
const skip = process.env.DATABASE_URL ? false : "DATABASE_URL not set (needs a migrated database)";

const trail: DiscoveryCandidateInput[] = [
  {
    url: "https://bank.example/cards/gold",
    stage: "sitemap",
    decision: "candidate",
    reason: "Card-related URL pattern in the sitemap",
    foundOn: "https://bank.example/sitemap.xml",
  },
  {
    url: "https://bank.example/offers/travel",
    stage: "ai",
    decision: "rejected",
    reason: "No credit-card terms on the page",
    confidence: 0.6,
    classifier: "deterministic-stub-v1",
    foundOn: "https://bank.example/",
    linkText: "Travel offers",
  },
  {
    url: "https://bank.example/personal/platinum",
    stage: "heuristic",
    decision: "candidate",
    reason: "Card-related link text",
    foundOn: "https://bank.example/",
    linkText: "Visa Platinum",
  },
];

async function withRun(work: (tx: Prisma.TransactionClient, runId: string) => Promise<void>) {
  const prisma = new PrismaClient();
  const id = "sft50_" + randomUUID().replaceAll("-", "");
  try {
    await prisma.$transaction(async (tx) => {
      await tx.bank.create({
        data: { id, slug: id, nameAr: "بنك", nameEn: "Bank", homepageUrl: "https://bank.example/" },
      });
      await tx.crawlRun.create({ data: { id, bankId: id, trigger: "manual" } });
      await work(tx, id);
      throw new Rollback();
    });
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  } finally {
    await prisma.$disconnect();
  }
}

test(
  "a run's discovery trail is stored and read back with each URL's stage",
  { skip },
  async () => {
    await withRun(async (tx, runId) => {
      assert.equal(await saveDiscoveryCandidates(runId, trail, tx), 3);
      const rows = await findDiscoveryCandidates(runId, {}, tx);
      // Ordered by stage (sitemap, heuristic, ai), so an admin reads the cascade in order.
      assert.deepEqual(
        rows.map((row) => [row.stage, row.decision, row.url]),
        [
          ["sitemap", "candidate", "https://bank.example/cards/gold"],
          ["heuristic", "candidate", "https://bank.example/personal/platinum"],
          ["ai", "rejected", "https://bank.example/offers/travel"],
        ],
      );
      const ai = rows[2];
      assert.equal(ai?.confidence, 0.6);
      assert.equal(ai?.classifier, "deterministic-stub-v1");
      assert.equal(ai?.linkText, "Travel offers");
      assert.equal(rows[0]?.foundOn, "https://bank.example/sitemap.xml");

      const candidates = await findDiscoveryCandidates(runId, { decision: "candidate" }, tx);
      assert.equal(candidates.length, 2);

      // Saving the run again replaces its trail rather than duplicating it.
      assert.equal(await saveDiscoveryCandidates(runId, trail.slice(0, 1), tx), 1);
      assert.equal((await findDiscoveryCandidates(runId, {}, tx)).length, 1);
    });
  },
);

test("the database refuses a confidence outside 0–1", { skip }, async () => {
  await withRun(async (tx, runId) => {
    await assert.rejects(
      saveDiscoveryCandidates(
        runId,
        [{ ...trail[1], confidence: 1.5 } as DiscoveryCandidateInput],
        tx,
      ),
      /discovery_candidate_confidence_check|check constraint|23514/i,
    );
  });
});
