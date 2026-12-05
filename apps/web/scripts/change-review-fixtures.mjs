import { recordExtraction } from "@sift/db";
import { readPublishedDraft } from "../../../packages/db/dist/published-draft.js";
import { extractAndRecord } from "../../ingest/dist/extract/record.js";

/** Real recorder requests from stored model responses; never calls a bank or model. */
export async function seedChangeReviewFixtures(db) {
  const cards = await db.card.findMany({
    where: { status: "published" },
    orderBy: { id: "asc" },
    take: 2,
  });
  const requests = [];
  for (const [index, card] of cards.entries()) {
    const draft = await readPublishedDraft(db, card.id, "en");
    draft.fees.annualFee = (draft.fees.annualFee ?? 0) + 125;
    draft.minMonthlyIncome = (draft.minMonthlyIncome ?? 0) + 1000;
    if (index === 0)
      draft.rewardTiers.push({
        spendingCategory: "dining",
        rewardType: "cashback",
        rate: 4,
        rateUnit: "percent",
        cap: null,
        capPeriod: null,
        minSpend: null,
        condition: "Fixture dining purchases",
      });
    const result = await extractAndRecord(
      { url: card.canonicalUrl, html: `SFT-72 fixture ${index} v1` },
      {
        id: "fixture",
        extract: async () => ({
          extractor: "fixture",
          language: "en",
          raw: JSON.stringify(draft),
          validation: { ok: true, draft, missingFields: [] },
        }),
      },
      { bankId: card.bankId, crawlRunId: null, record: (input) => recordExtraction(input, db) },
    );
    if (!result.recorded)
      throw new Error("Change-review preview must use a fresh disposable database");
    requests.push({ id: result.id, cardId: card.id });
  }
  return requests;
}
