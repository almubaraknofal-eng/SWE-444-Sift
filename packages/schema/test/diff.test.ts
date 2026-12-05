import { describe, expect, it } from "vitest";
import { diffDrafts, normaliseDraft, roundFigure, type ExtractedCard } from "../src/index";
import { loadExtractionFixture } from "./extraction-fixtures";

const draft = (name: string) => loadExtractionFixture(name) as ExtractedCard;

describe("canonical normalisation before diffing (S-50)", () => {
  it("reports no change for the same page with tiers in another order", () => {
    expect(diffDrafts(draft("en-gold-card"), draft("en-gold-card-reordered"))).toEqual([]);
    expect(normaliseDraft(draft("en-gold-card"))).toEqual(
      normaliseDraft(draft("en-gold-card-reordered")),
    );
  });

  it("reports no change for 1.5 against 1.50, whether JSON, a database decimal or float noise", () => {
    const written = JSON.parse('{"rate": 1.50}') as { rate: number };
    const before = draft("en-gold-card");
    const tiers = (rate: number) =>
      before.rewardTiers.map((t, i) => (i === 0 ? { ...t, rate } : t));
    expect(diffDrafts(before, { ...before, rewardTiers: tiers(written.rate) })).toEqual([]);
    expect(diffDrafts(before, { ...before, rewardTiers: tiers(Number("1.50")) })).toEqual([]);
    expect(diffDrafts(before, { ...before, rewardTiers: tiers(0.1 + 1.4) })).toEqual([]);
    expect(roundFigure(1.50000001)).toBe(1.5);
  });

  it("reports a genuine rate change from 1% to 1.5%, naming the field and both values", () => {
    expect(diffDrafts(draft("en-general-1pct"), draft("en-general-1-5pct"))).toEqual([
      { field: "rewardTiers[general/cashback/percent].rate", oldValue: 1, newValue: 1.5 },
    ]);
  });

  it("reports fee changes, and tells 'not stated' apart from free", () => {
    const before = draft("en-gold-card");
    expect(diffDrafts(before, { ...before, fees: { ...before.fees, annualFee: 400 } })).toEqual([
      { field: "fees.annualFee", oldValue: 350, newValue: 400 },
    ]);
    expect(diffDrafts(before, { ...before, fees: { ...before.fees, issuanceFee: null } })).toEqual([
      { field: "fees.issuanceFee", oldValue: 0, newValue: null },
    ]);
  });

  it("ignores spacing and Unicode form in prose, but not a change of wording", () => {
    const before = draft("ar-gold-card");
    const spaced = { ...before, eligibility: `  ${before.eligibility?.replace(" ", "   ")} ` };
    expect(diffDrafts(before, spaced)).toEqual([]);
    // U+FEFB is the presentation form of لا; NFKC folds it to the two letters.
    const presentation = { ...before, name: before.name?.replace("لا", "ﻻ") ?? null };
    expect(diffDrafts(before, presentation)).toEqual([]);
    const reworded = { ...before, eligibility: "المواطنون فقط." };
    expect(diffDrafts(before, reworded)).toEqual([
      { field: "eligibility", oldValue: before.eligibility, newValue: "المواطنون فقط." },
    ]);
  });

  it("reports an added or removed tier whole, and matches same-key bands in order", () => {
    const before = draft("en-gold-card");
    const [dining] = before.rewardTiers;
    if (!dining) throw new Error("fixture");
    const removed = diffDrafts(before, { ...before, rewardTiers: before.rewardTiers.slice(1) });
    expect(removed).toEqual([
      {
        field: "rewardTiers[dining/cashback/percent]",
        oldValue: expect.objectContaining({ rate: 1.5 }),
        newValue: null,
      },
    ]);
    const bands = (rates: number[]) => ({
      ...before,
      rewardTiers: rates.map((rate, i) => ({ ...dining, rate, minSpend: (i + 1) * 1000 })),
    });
    expect(
      diffDrafts(bands([1, 2]), {
        ...bands([1, 2]),
        rewardTiers: bands([1, 2]).rewardTiers.reverse(),
      }),
    ).toEqual([]);
    expect(diffDrafts(bands([1, 2]), bands([1, 3]))).toEqual([
      { field: "rewardTiers[dining/cashback/percent#2].rate", oldValue: 2, newValue: 3 },
    ]);
  });
});
