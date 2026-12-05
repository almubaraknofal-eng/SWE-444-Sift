import { describe, expect, it } from "vitest";
import {
  parseReviewState,
  pendingPayload,
  reviewedCardFormInput,
  salvageDraft,
  undecidedKeys,
  validateExtraction,
  type ExtractedCard,
} from "../src/index";
import { loadExtractionFixture } from "./extraction-fixtures";

const raw = (name: string) => JSON.stringify(loadExtractionFixture(name));
const context = { bankId: "bank_1", sourceUrl: "https://bank.example/cards/gold" };

describe("the stored payload (S-45)", () => {
  it("keeps the raw response and no draft when validation failed", () => {
    const text = raw("rate-as-text");
    const payload = pendingPayload({
      extractor: "fake",
      language: "en",
      extractedAt: new Date("2026-12-05T10:00:00Z"),
      raw: text,
      validation: validateExtraction(text),
      pageText: "Gold card",
    });
    expect(payload.draft).toBeNull();
    expect(payload.raw).toBe(text);
    expect(payload.extractedAt).toBe("2026-12-05T10:00:00.000Z");
    // The salvaged part pre-fills the manual form (S-32): the bad tier is dropped, not coerced.
    expect(payload.salvaged?.name).toBe("Example Gold Cashback Card");
    expect(payload.salvaged?.fees.annualFee).toBe(350);
    expect(payload.salvaged?.rewardTiers).toHaveLength(1);
  });

  it("names missing fields on a partial draft", () => {
    const text = raw("partial-no-annual-fee");
    const payload = pendingPayload({
      extractor: "fake",
      language: "en",
      extractedAt: new Date(),
      raw: text,
      validation: validateExtraction(text),
      pageText: "",
    });
    expect(payload.draft?.name).toBe("Example Gold Cashback Card");
    expect(payload.missingFields).toEqual(["rewardType", "fees.annualFee"]);
  });
});

describe("salvaging a failed response (S-32)", () => {
  it("keeps only values that pass on their own", () => {
    const salvaged = salvageDraft(
      JSON.stringify({
        name: "Gold",
        fees: { annualFee: "350 SAR", latePaymentFee: 100 },
        network: "amex?",
      }),
      "en",
    );
    expect(salvaged).toEqual({ language: "en", name: "Gold", fees: { latePaymentFee: 100 } });
  });

  it("returns only the language when the response is not JSON", () => {
    expect(salvageDraft("I could not read the page", "ar")).toEqual({ language: "ar", fees: {} });
  });
});

describe("field-by-field review (S-30)", () => {
  const draft = loadExtractionFixture("en-gold-card") as ExtractedCard;

  it("accepts, edits and rejects fields independently", () => {
    const input = reviewedCardFormInput(
      draft,
      {
        name: { decision: "accept" },
        "fees.annualFee": { decision: "edit", value: "300" },
        "fees.latePaymentFee": { decision: "reject" },
        shariaCompliant: { decision: "reject" },
        "rewardTiers.0": { decision: "accept" },
        "rewardTiers.1": { decision: "reject" },
      },
      context,
    );
    expect(input.text.en.name).toBe("Example Gold Cashback Card");
    expect(input.fees.annualFee).toBe("300");
    expect(input.fees.latePaymentFee).toBe("");
    expect(input.shariaCompliant).toBe("unknown");
    expect(input.tiers.map((t) => t.spendingCategory)).toEqual(["dining"]);
    expect(input.sourceUrl).toBe(context.sourceUrl);
  });

  it("carries nothing the administrator has not decided on", () => {
    const input = reviewedCardFormInput(draft, {}, context);
    expect(input.text.en.name).toBe("");
    expect(input.fees.fxMarkupPct).toBe("");
    expect(input.rewardType).toBe("");
    expect(input.tiers).toEqual([]);
  });

  it("lists what is still undecided, so progress can be resumed", () => {
    const keys = undecidedKeys(draft, { name: { decision: "accept" } });
    expect(keys).not.toContain("name");
    expect(keys).toContain("rewardTiers.1");
  });

  it("refuses unknown fields and malformed decisions", () => {
    expect(parseReviewState({ name: { decision: "accept" } }).ok).toBe(true);
    expect(parseReviewState({ password: { decision: "accept" } }).ok).toBe(false);
    expect(parseReviewState({ name: { decision: "edit" } }).ok).toBe(false);
    expect(parseReviewState({ "rewardTiers.x": { decision: "accept" } }).ok).toBe(false);
  });
});
