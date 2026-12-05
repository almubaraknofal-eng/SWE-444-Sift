import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  decideChanges,
  findPublishedCardById,
  loadChangeReview,
  recordExtraction,
  type PrismaClient,
} from "@sift/db";
import { validateExtraction, type ChangeDecisions, type ExtractedCard } from "@sift/schema";
import { extractAndRecord } from "../../../ingest/src/extract/record";
import { readPublishedDraft } from "../../../../packages/db/src/published-draft";
import { CardDetail } from "@/components/CardDetail";
import { materialField } from "../email/material";
import { seedCard, startTestDatabase, type TestDatabase } from "../email/test-database";
let database: TestDatabase;
let db: PrismaClient;
let adminId: string;
beforeAll(async () => {
  database = await startTestDatabase();
  db = database.db;
  adminId = (await db.user.create({ data: { email: "reviewer@s72.example", role: "admin" } })).id;
}, 30000);
afterAll(async () => {
  await database?.close();
});
async function fixture() {
  const card = await seedCard(db, {
    slug: randomUUID(),
    nameEn: "Review Gold",
    nameAr: "بطاقة ذهبية",
  });
  const draft = await readPublishedDraft(db, card.id, "en");
  return { card, draft };
}
async function record(
  card: {
    bankId: string;
    canonicalUrl: string;
  },
  draft: ExtractedCard,
  html = "source-v1",
) {
  const raw = JSON.stringify(draft);
  // Use the same extraction->payload->recorder entry point as the scheduled worker. Only the
  // external model/page response is a fixture; routing, diffing and storage are production code.
  return extractAndRecord(
    { url: card.canonicalUrl, html },
    {
      id: "fixture",
      extract: async () => ({
        extractor: "fixture",
        language: draft.language,
        raw,
        validation: validateExtraction(raw),
      }),
    },
    { bankId: card.bankId, crawlRunId: null, record: (input) => recordExtraction(input, db) },
  );
}
async function queued(card: Parameters<typeof record>[0], draft: ExtractedCard, html?: string) {
  const result = await record(card, draft, html);
  expect(result.recorded).toBe(true);
  if (!result.recorded) throw new Error("no request");
  const review = await loadChangeReview(result.id, db);
  expect(review?.valid).toBe(true);
  expect(review?.stale).toBe(false);
  return must(review);
}
async function decide(
  review: NonNullable<Awaited<ReturnType<typeof loadChangeReview>>>,
  choices: ChangeDecisions,
  intent: "save" | "apply" = "apply",
) {
  return decideChanges(
    review.request.id,
    review.token,
    review.request.reviewVersion,
    choices,
    intent,
    adminId,
    db,
  );
}
const all = (
  review: NonNullable<Awaited<ReturnType<typeof loadChangeReview>>>,
  decision: "accepted" | "rejected",
) => Object.fromEntries(review.fields.map((f) => [f.key, { decision }]));
async function facts(id: string) {
  return db.card.findUniqueOrThrow({
    where: { id },
    include: {
      fee: true,
      translations: true,
      rewardTiers: { include: { translations: true } },
      fieldSources: true,
    },
  });
}
describe("SFT-72 real recording and review against disposable PostgreSQL", () => {
  it("shows only the canonical diff; applies one accepted field, preserves the rejected field, and renders the new public date", async () => {
    const { card, draft } = await fixture();
    draft.fees.annualFee = 450;
    draft.minMonthlyIncome = 7000;
    const review = await queued(card, draft);
    expect(review.request.kind).toBe("field_change");
    expect(review.fields.map((f) => [f.key, f.current, f.proposed])).toEqual([
      ["minMonthlyIncome", null, 7000],
      ["fees.annualFee", 300, 450],
    ]);
    expect(
      await decide(review, {
        "fees.annualFee": { decision: "accepted" },
        minMonthlyIncome: { decision: "rejected" },
      }),
    ).toBe("applied");
    const publicCard = await findPublishedCardById(card.id, "en", db);
    expect(publicCard?.fee?.annualFee?.toNumber()).toBe(450);
    expect(publicCard?.minMonthlyIncome).toBe(null);
    expect(must(must(publicCard).verifiedAt).getTime()).toBeGreaterThan(
      must(card.verifiedAt).getTime(),
    );
    const changes = await db.cardChange.findMany({
      where: { pendingRequestId: review.request.id },
    });
    expect(changes.map((c) => c.fieldName)).toEqual(["fee.annual_fee"]);
    expect(materialField(must(changes[0]).fieldName)).not.toBe(null);
    expect(changes[0]?.approvedAt).toEqual(publicCard?.verifiedAt);
    for (const locale of ["ar", "en"] as const) {
      const visible = await findPublishedCardById(card.id, locale, db);
      const html = renderToStaticMarkup(<CardDetail card={must(visible)} locale={locale} />);
      expect(html).toContain(must(must(publicCard).verifiedAt).toISOString());
      expect(html).toContain("450");
      expect(html).not.toContain("7,000");
    }
    expect(await record(card, draft)).toMatchObject({
      recorded: false,
      reason: "rejected_unchanged",
    });
    const raised = await queued(card, draft, "source-v2");
    expect(raised.fields.map((f) => f.key)).toEqual(["minMonthlyIncome"]);
  });
  it("rejects all without changing any published fact or date; suppresses identical source and permits changed source", async () => {
    const { card, draft } = await fixture();
    draft.fees.annualFee = 900;
    const review = await queued(card, draft);
    const before = await facts(card.id);
    expect(await decide(review, all(review, "rejected"))).toBe("rejected");
    expect(await facts(card.id)).toEqual(before);
    expect(await db.cardChange.count({ where: { cardId: card.id } })).toBe(0);
    expect(await record(card, draft)).toMatchObject({
      recorded: false,
      reason: "rejected_unchanged",
    });
    expect((await queued(card, draft, "changed page")).fields).toHaveLength(1);
  });
  it("saves, resumes, then applies using a fresh token; refuses an old token and a duplicate submission", async () => {
    const { card, draft } = await fixture();
    draft.fees.annualFee = 400;
    const review = await queued(card, draft);
    expect(await decide(review, all(review, "accepted"), "save")).toBe("saved");
    expect(await decide(review, all(review, "accepted"))).toBe("conflict");
    const resumed = must(await loadChangeReview(review.request.id, db));
    expect(resumed.request.reviewDraft).toEqual(all(review, "accepted"));
    expect(await decide(resumed, resumed.request.reviewDraft)).toBe("applied");
    expect(await decide(resumed, resumed.request.reviewDraft)).toBe("closed");
  });
  it("a source reverting after another reviewed revision is eligible for review again", async () => {
    const { card, draft } = await fixture();
    draft.fees.annualFee = 900;
    const first = await queued(card, draft, "source-v1");
    expect(await decide(first, all(first, "rejected"))).toBe("rejected");
    const second = await queued(card, draft, "source-v2");
    expect(await decide(second, all(second, "rejected"))).toBe("rejected");
    expect((await queued(card, draft, "source-v1")).fields).toHaveLength(1);
  });
  it("adds a reward tier and rejects removing another, preserving its other-language condition", async () => {
    const { card, draft } = await fixture();
    const tier = await db.rewardTier.findFirstOrThrow({ where: { cardId: card.id } });
    await db.rewardTierTranslation.create({
      data: { rewardTierId: tier.id, locale: "ar", condition: "شرط عربي" },
    });
    draft.rewardTiers = [
      {
        ...must(draft.rewardTiers[0]),
        spendingCategory: "dining",
        rate: 5,
        condition: "Dining purchases",
      },
    ];
    const review = await queued(card, draft);
    expect(review.fields.map((f) => f.key)).toEqual([
      "rewardTiers[dining/cashback/percent]",
      "rewardTiers[general/cashback/percent]",
    ]);
    expect(
      await decide(review, {
        [must(review.fields[0]).key]: { decision: "accepted" },
        [must(review.fields[1]).key]: { decision: "rejected" },
      }),
    ).toBe("applied");
    const after = await facts(card.id);
    expect(after.rewardTiers).toHaveLength(2);
    expect(after.rewardTiers.find((t) => t.id === tier.id)?.translations[0]?.condition).toBe(
      "شرط عربي",
    );
    expect(await record(card, draft)).toMatchObject({
      recorded: false,
      reason: "rejected_unchanged",
    });
  });
  it("accepts a tier removal while rejecting an addition", async () => {
    const { card, draft } = await fixture();
    draft.rewardTiers = [{ ...must(draft.rewardTiers[0]), spendingCategory: "dining" }];
    const review = await queued(card, draft);
    const choices = all(review, "rejected");
    choices["rewardTiers[general/cashback/percent]"] = { decision: "accepted" };
    expect(await decide(review, choices)).toBe("applied");
    expect((await facts(card.id)).rewardTiers).toHaveLength(0);
    expect(await record(card, draft)).toMatchObject({
      recorded: false,
      reason: "rejected_unchanged",
    });
  });
  it("matches reordered spend bands canonically and edits only the selected tier field", async () => {
    const { card } = await fixture();
    await db.rewardTier.create({
      data: {
        cardId: card.id,
        rewardType: "cashback",
        spendingCategory: "general",
        rate: 2,
        rateUnit: "percent",
        minSpend: 2000,
        sortOrder: 1,
      },
    });
    const draft = await readPublishedDraft(db, card.id, "en");
    draft.rewardTiers.reverse();
    must(draft.rewardTiers[0]).rate = 3;
    must(draft.rewardTiers[0]).cap = 100;
    const review = await queued(card, draft);
    expect(review.fields.map((f) => f.key)).toEqual([
      "rewardTiers[general/cashback/percent#2].rate",
      "rewardTiers[general/cashback/percent#2].cap",
    ]);
    const choices = all(review, "rejected");
    choices[must(review.fields[0]).key] = { decision: "accepted" };
    expect(await decide(review, choices)).toBe("applied");
    const after = await facts(card.id);
    expect(after.rewardTiers.find((t) => t.sortOrder === 0)?.rate.toNumber()).toBe(1);
    expect(after.rewardTiers.find((t) => t.sortOrder === 1)?.rate.toNumber()).toBe(3);
    expect(after.rewardTiers.find((t) => t.sortOrder === 1)?.cap).toBe(null);
    expect(await record(card, draft)).toMatchObject({
      recorded: false,
      reason: "rejected_unchanged",
    });
  });
  it("applies prose and nullable tier conditions only to the extraction language", async () => {
    const { card, draft } = await fixture();
    const tier = await db.rewardTier.findFirstOrThrow({ where: { cardId: card.id } });
    await db.rewardTierTranslation.createMany({
      data: [
        { rewardTierId: tier.id, locale: "en", condition: "Old condition" },
        { rewardTierId: tier.id, locale: "ar", condition: "شرط عربي" },
      ],
    });
    draft.eligibility = "New requirement";
    const review = await queued(card, draft);
    expect(await decide(review, all(review, "accepted"))).toBe("applied");
    const after = await facts(card.id);
    expect(after.translations.find((t) => t.locale === "ar")?.eligibility).toBe(null);
    expect(after.translations.find((t) => t.locale === "en")?.eligibility).toBe("New requirement");
    expect(after.rewardTiers[0]?.translations.map((t) => t.locale)).toEqual(["ar"]);
  });
  it("does not raise changes for formatting or tier ordering alone", async () => {
    const { card, draft } = await fixture();
    draft.name = " Review   Gold ";
    expect(await record(card, draft)).toMatchObject({
      recorded: false,
      reason: "unchanged",
      cardId: card.id,
    });
  });
  it("refuses stale published facts, incomplete decisions, and forged paths without writes", async () => {
    const { card, draft } = await fixture();
    draft.fees.annualFee = 400;
    const review = await queued(card, draft);
    const before = await facts(card.id);
    expect(await decide(review, {})).toBe("incomplete");
    expect(await decide(review, { hacked: { decision: "accepted" } })).toBe("invalid");
    expect(await facts(card.id)).toEqual(before);
    await db.fee.update({ where: { cardId: card.id }, data: { annualFee: 350 } });
    const stale = must(await loadChangeReview(review.request.id, db));
    expect(stale.stale).toBe(true);
    expect(await decide(stale, all(stale, "accepted"))).toBe("conflict");
  });
  it("refuses an invalid combination of independently accepted tier fields atomically", async () => {
    const { card, draft } = await fixture();
    must(draft.rewardTiers[0]).cap = 100;
    must(draft.rewardTiers[0]).capPeriod = "monthly";
    const review = await queued(card, draft);
    const before = await facts(card.id);
    const choices = all(review, "rejected");
    choices["rewardTiers[general/cashback/percent].capPeriod"] = { decision: "accepted" };
    expect(await decide(review, choices)).toBe("invalidValues");
    expect(await facts(card.id)).toEqual(before);
    expect((await loadChangeReview(review.request.id, db))?.request.status).toBe("pending");
  });
  it("can review already-queued version-1 drafts without SFT-72 metadata", async () => {
    const { card, draft } = await fixture();
    draft.fees.annualFee = 450;
    const review = await queued(card, draft);
    const { changeReview: _state, ...payload } = must(review.payload);
    await db.pendingRequest.update({ where: { id: review.request.id }, data: { payload } });
    const existing = must(await loadChangeReview(review.request.id, db));
    expect(existing.valid).toBe(true);
    expect(await decide(existing, all(existing, "accepted"))).toBe("applied");
  });
  it("replaces a removed tier with an accepted new tier in one transaction", async () => {
    const { card, draft } = await fixture();
    draft.rewardTiers = [{ ...must(draft.rewardTiers[0]), spendingCategory: "dining", rate: 5 }];
    const review = await queued(card, draft);
    expect(await decide(review, all(review, "accepted"))).toBe("applied");
    const after = await facts(card.id);
    expect(after.rewardTiers).toHaveLength(1);
    expect(after.rewardTiers[0]?.spendingCategory).toBe("dining");
    expect(await record(card, draft)).toMatchObject({ recorded: false, reason: "unchanged" });
  });
  it("resolves concurrent submissions at most once without duplicate audit rows", async () => {
    const { card, draft } = await fixture();
    draft.fees.annualFee = 410;
    const review = await queued(card, draft);
    const results = await Promise.all([
      decide(review, all(review, "accepted")),
      decide(review, all(review, "accepted")),
    ]);
    expect(results.filter((r) => r === "applied")).toHaveLength(1);
    expect(results.every((r) => ["applied", "conflict", "closed"].includes(r))).toBe(true);
    expect(await db.cardChange.count({ where: { pendingRequestId: review.request.id } })).toBe(1);
  });
  it("refuses monetary precision loss instead of silently rounding an accepted value", async () => {
    const { card, draft } = await fixture();
    draft.fees.annualFee = 300.1234;
    const review = await queued(card, draft);
    const before = await facts(card.id);
    expect(await decide(review, all(review, "accepted"))).toBe("invalidValues");
    expect(await facts(card.id)).toEqual(before);
  });
});

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Required fixture value missing");
  return value;
}
