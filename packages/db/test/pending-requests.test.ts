/**
 * SFT-57/58/64: extractions become pending requests, never cards; the queue filters and sorts;
 * review progress is kept; a rejection is final for unchanged content.
 * Needs a migrated PostgreSQL (CI's throwaway database); skipped without DATABASE_URL.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import { pendingPayload, validateExtraction, type PendingPayload } from "@sift/schema";
import {
  findPendingRequest,
  listPendingRequests,
  markPendingRequestApproved,
  recordExtraction,
  rejectPendingRequest,
  saveReviewProgress,
} from "../src/pending-requests.js";

const skip = process.env.DATABASE_URL ? false : "DATABASE_URL not set (needs a migrated database)";

const draftJson = JSON.stringify({
  language: "en",
  isCardPage: true,
  name: "Test Gold",
  bankName: "Test Bank",
  network: "visa",
  rewardType: "cashback",
  shariaCompliant: null,
  minMonthlyIncome: null,
  fees: {
    annualFee: 100,
    issuanceFee: null,
    supplementaryCardFee: null,
    fxMarkupPct: null,
    cashAdvanceFee: null,
    latePaymentFee: null,
  },
  feeWaiverCondition: null,
  rewardTiers: [],
  eligibility: null,
  benefitsDescription: null,
  rewardConditions: null,
});

function payload(raw: string, at: Date): PendingPayload {
  return pendingPayload({
    extractor: "test",
    language: "en",
    extractedAt: at,
    raw,
    validation: validateExtraction(raw),
    pageText: "Test Gold page",
  });
}

test("pending requests", { skip }, async (t) => {
  const db = new PrismaClient();
  const tag = randomUUID().slice(0, 8);
  const banks = await Promise.all(
    ["a", "b"].map((x) =>
      db.bank.create({
        data: {
          slug: `pr-${x}-${tag}`,
          nameAr: `بنك ${x}`,
          nameEn: `Bank ${x} ${tag}`,
          homepageUrl: `https://bank-${tag}.example/`,
          entryUrls: { create: { url: `https://bank-${tag}.example/` } },
        },
      }),
    ),
  );
  const [bankA, bankB] = banks as [(typeof banks)[0], (typeof banks)[0]];
  const run = await db.crawlRun.create({ data: { bankId: bankA.id, trigger: "scheduled" } });
  const reviewer = await db.user.create({
    data: { email: `reviewer-${tag}@example.com`, role: "admin", passwordHash: "x" },
  });
  const url = (path: string) => `https://bank-${tag}.example${path}`;
  const t0 = new Date("2026-12-01T10:00:00Z");
  const later = (hours: number) => new Date(t0.getTime() + hours * 3_600_000);

  try {
    await t.test(
      "a published identity queues only real changes, linked to the same card",
      async () => {
        const canonical = url("/published");
        const source = await db.source.create({
          data: { bankId: bankA.id, url: canonical, sourceType: "html", fetchedAt: t0 },
        });
        const card = await db.card.create({
          data: {
            bankId: bankA.id,
            sourceId: source.id,
            canonicalUrl: canonical,
            normalisedName: "test gold",
            network: "visa",
            rewardType: "cashback",
            status: "published",
            verifiedAt: t0,
            translations: { create: { locale: "en", name: "Test Gold" } },
            fee: { create: { annualFee: 100 } },
          },
        });
        const record = (raw: string, pageUrl: string) =>
          recordExtraction(
            {
              bankId: bankA.id,
              crawlRunId: run.id,
              url: pageUrl,
              pageContent: raw,
              payload: payload(raw, t0),
              validationErrors: raw === "invalid" ? ["Invalid response"] : null,
              now: t0,
            },
            db,
          );
        assert.deepEqual(await record(draftJson, `${canonical}?utm_source=repeat`), {
          recorded: false,
          reason: "unchanged",
          cardId: card.id,
        });
        const updated = draftJson.replace('"annualFee":100', '"annualFee":150');
        const result = await record(updated, `${canonical}?utm_source=changed`);
        assert.ok(result.recorded);
        const row = await findPendingRequest(result.id, db);
        assert.equal(row?.kind, "field_change");
        assert.equal(row?.kind, "field_change");
        assert.equal(row?.cardId, card.id);
        assert.equal(row?.status, "pending");
        assert.equal(row?.crawlRun?.id, run.id);
        assert.equal(row?.source.url, `${canonical}?utm_source=changed`);
        assert.equal(row?.payload.draft?.fees.annualFee, 150);
        assert.deepEqual(await record(updated, canonical), {
          recorded: false,
          reason: "already_pending",
          id: result.id,
        });
        assert.equal(await db.pendingRequest.count({ where: { bankId: bankA.id } }), 1);
        assert.equal(await db.card.count({ where: { bankId: bankA.id } }), 1);
        assert.equal(
          (await db.fee.findUniqueOrThrow({ where: { cardId: card.id } })).annualFee?.toNumber(),
          100,
        );
        assert.ok(
          await rejectPendingRequest(result.id, { userId: reviewer.id, reason: "Check again" }, db),
        );
        const failed = await record("invalid", canonical);
        assert.ok(failed.recorded);
        const failedRow = await findPendingRequest(failed.id, db);
        assert.equal(failedRow?.status, "failed_validation");
        assert.equal(failedRow?.kind, "field_change");
        assert.equal(failedRow?.cardId, card.id);
        await db.pendingRequest.deleteMany({ where: { cardId: card.id } });
        await db.card.delete({ where: { id: card.id } });
      },
    );

    await t.test("a valid extraction is pending and is not a card", async () => {
      const result = await recordExtraction(
        {
          bankId: bankA.id,
          crawlRunId: run.id,
          url: url("/gold"),
          pageContent: "<p>gold v1</p>",
          payload: payload(draftJson, t0),
          validationErrors: null,
          now: t0,
        },
        db,
      );
      assert.deepEqual(result.recorded && result.status, "pending");
      assert.equal(await db.card.count({ where: { bankId: bankA.id } }), 0);
    });

    await t.test(
      "a failed extraction is stored for manual review, with its raw response",
      async () => {
        const raw = "not json at all";
        const result = await recordExtraction(
          {
            bankId: bankB.id,
            crawlRunId: null,
            url: url("/broken"),
            pageContent: "<p>broken</p>",
            payload: payload(raw, later(2)),
            validationErrors: ["(root): not valid JSON"],
            now: later(2),
          },
          db,
        );
        assert.ok(result.recorded);
        const stored = await findPendingRequest(result.id, db);
        assert.ok(stored && stored.kind !== "withdrawal");
        assert.equal(stored?.status, "failed_validation");
        assert.equal(stored?.payload.raw, raw);
        assert.equal(stored?.payload.draft, null);
        assert.deepEqual(stored?.validationErrors, ["(root): not valid JSON"]);
      },
    );

    await t.test("the same page is not queued twice", async () => {
      const again = await recordExtraction(
        {
          bankId: bankA.id,
          crawlRunId: run.id,
          url: url("/gold"),
          pageContent: "<p>gold v1</p>",
          payload: payload(draftJson, later(1)),
          validationErrors: null,
        },
        db,
      );
      assert.equal(!again.recorded && again.reason, "already_pending");
    });

    await t.test(
      "the queue shows source, time and run; filters by bank; sorts by age",
      async () => {
        const mine = (rows: Awaited<ReturnType<typeof listPendingRequests>>) =>
          rows.filter((r) => r.bank.id === bankA.id || r.bank.id === bankB.id);
        const oldest = mine(await listPendingRequests({ order: "oldest" }, db));
        assert.deepEqual(
          oldest.map((r) => r.source.url),
          [url("/gold"), url("/broken")],
        );
        assert.equal(oldest[0]?.crawlRun?.id, run.id);
        assert.equal(oldest[0]?.extractedAt.toISOString(), t0.toISOString());
        assert.equal(oldest[0]?.name, "Test Gold");
        const newest = mine(await listPendingRequests({ order: "newest" }, db));
        assert.deepEqual(
          newest.map((r) => r.source.url),
          [url("/broken"), url("/gold")],
        );
        const onlyB = await listPendingRequests({ bankId: bankB.id }, db);
        assert.deepEqual(
          onlyB.map((r) => r.source.url),
          [url("/broken")],
        );
      },
    );

    const [gold] = await listPendingRequests({ bankId: bankA.id }, db);
    assert.ok(gold);

    await t.test("review progress is kept", async () => {
      assert.ok(await saveReviewProgress(gold.id, { name: { decision: "accept" } }, db));
      const stored = await findPendingRequest(gold.id, db);
      assert.ok(stored && stored.kind !== "withdrawal");
      assert.deepEqual(stored?.payload.review, { name: { decision: "accept" } });
      assert.equal(stored?.payload.raw, draftJson, "saving progress keeps the raw response");
      const [row] = await listPendingRequests({ bankId: bankA.id }, db);
      assert.equal(row?.reviewStarted, true);
    });

    await t.test(
      "rejecting needs a reason; a rejected unchanged page does not come back",
      async () => {
        assert.equal(
          await rejectPendingRequest(gold.id, { userId: reviewer.id, reason: "  " }, db),
          false,
        );
        assert.ok(
          await rejectPendingRequest(
            gold.id,
            { userId: reviewer.id, reason: "Not a credit card" },
            db,
          ),
        );
        assert.equal((await listPendingRequests({ bankId: bankA.id }, db)).length, 0);
        const stored = await findPendingRequest(gold.id, db);
        assert.equal(stored?.reviewNote, "Not a credit card");
        const same = await recordExtraction(
          {
            bankId: bankA.id,
            crawlRunId: run.id,
            url: url("/gold"),
            pageContent: "<p>gold v1</p>",
            payload: payload(draftJson, later(24)),
            validationErrors: null,
          },
          db,
        );
        assert.equal(!same.recorded && same.reason, "rejected_unchanged");
        const changed = await recordExtraction(
          {
            bankId: bankA.id,
            crawlRunId: run.id,
            url: url("/gold"),
            pageContent: "<p>gold v2: new fees</p>",
            payload: payload(draftJson, later(25)),
            validationErrors: null,
          },
          db,
        );
        assert.ok(changed.recorded, "a changed page is reviewed again");
      },
    );

    await t.test("an approved request leaves the queue and cannot be approved twice", async () => {
      const [open] = await listPendingRequests({ bankId: bankA.id }, db);
      assert.ok(open);
      const now = later(30);
      const source = await db.source.findFirstOrThrow({ where: { url: url("/gold") } });
      const card = await db.card.create({
        data: {
          bankId: bankA.id,
          sourceId: source.id,
          canonicalUrl: url("/gold"),
          normalisedName: `test gold ${tag}`,
          rewardType: "cashback",
        },
      });
      await db.$transaction((tx) =>
        markPendingRequestApproved(tx, open.id, { userId: reviewer.id, cardId: card.id, now }),
      );
      assert.equal((await findPendingRequest(open.id, db))?.status, "approved");
      await assert.rejects(
        db.$transaction((tx) =>
          markPendingRequestApproved(tx, open.id, { userId: reviewer.id, cardId: card.id, now }),
        ),
        /no longer open/,
      );
    });
  } finally {
    await db.pendingRequest.deleteMany({ where: { bankId: { in: [bankA.id, bankB.id] } } });
    await db.card.deleteMany({ where: { bankId: { in: [bankA.id, bankB.id] } } });
    await db.source.deleteMany({ where: { bankId: { in: [bankA.id, bankB.id] } } });
    await db.crawlRun.deleteMany({ where: { bankId: { in: [bankA.id, bankB.id] } } });
    await db.bank.deleteMany({ where: { id: { in: [bankA.id, bankB.id] } } });
    await db.user.delete({ where: { id: reviewer.id } });
    await db.$disconnect();
  }
});
