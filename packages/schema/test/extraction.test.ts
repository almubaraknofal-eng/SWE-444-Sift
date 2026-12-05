import { describe, expect, it } from "vitest";
import {
  draftToCardFormInput,
  extractionJsonSchema,
  parseCardForm,
  validateExtraction,
  type ExtractedCard,
} from "../src/index";
import { loadExtractionFixture } from "./extraction-fixtures";

const draft = (name: string) => {
  const result = validateExtraction(loadExtractionFixture(name));
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result;
};

describe("one schema, used to prompt and to validate (S-44)", () => {
  it("prompts with a strict JSON Schema listing every extracted field", () => {
    const schema = extractionJsonSchema() as {
      required: string[];
      additionalProperties: boolean;
      properties: { fees: { required: string[] } };
    };
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toEqual(
      expect.arrayContaining([
        "language",
        "name",
        "bankName",
        "fees",
        "feeWaiverCondition",
        "rewardTiers",
        "eligibility",
        "shariaCompliant",
      ]),
    );
    // Six amounts here + feeWaiverCondition above = the seven agreed fee fields.
    expect(schema.properties.fees.required).toHaveLength(6);
  });

  it("accepts a complete English draft with nothing missing", () => {
    const result = draft("en-gold-card");
    expect(result.draft.fees.fxMarkupPct).toBe(2.75);
    expect(result.missingFields).toEqual([]);
  });

  it("keeps an Arabic draft in Arabic", () => {
    const { draft: card } = draft("ar-gold-card");
    expect(card.language).toBe("ar");
    expect(card.name).toMatch(/^بطاقة/);
    expect(card.rewardTiers[0]?.condition).toBe("على مشتريات المطاعم.");
  });
});

describe("validation and routing (S-45)", () => {
  it("rejects a rate it cannot read as a number instead of coercing it", () => {
    const result = validateExtraction(loadExtractionFixture("rate-as-text"));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join("\n")).toMatch(/^rewardTiers\.0\.rate: /m);
  });

  it("never reads a rate of zero as a valid tier", () => {
    const card = loadExtractionFixture("en-gold-card") as ExtractedCard;
    const zero = { ...card, rewardTiers: [{ ...card.rewardTiers[0], rate: 0 }] };
    expect(validateExtraction(zero).ok).toBe(false);
  });

  it("stores a partial draft but names the fields to complete by hand", () => {
    const result = validateExtraction(loadExtractionFixture("partial-no-annual-fee"));
    expect(result).toMatchObject({ ok: true, missingFields: ["rewardType", "fees.annualFee"] });
  });

  it("rejects text that is not JSON, unknown keys and non-card pages", () => {
    expect(validateExtraction("Sorry, I cannot help with that.")).toMatchObject({ ok: false });
    const card = loadExtractionFixture("en-gold-card") as Record<string, unknown>;
    expect(validateExtraction({ ...card, annualFeeGuess: 0 })).toMatchObject({ ok: false });
    expect(validateExtraction({ ...card, isCardPage: false })).toMatchObject({
      ok: false,
      errors: ["(root): the page is not a card page"],
    });
  });

  it("reads JSON wrapped in a code fence, without changing it", () => {
    const text = "```json\n" + JSON.stringify(loadExtractionFixture("en-gold-card")) + "\n```";
    expect(validateExtraction(text).ok).toBe(true);
  });

  it("rejects a cap period with no cap", () => {
    const card = loadExtractionFixture("en-gold-card") as ExtractedCard;
    const tier = { ...card.rewardTiers[1], capPeriod: "monthly" };
    expect(validateExtraction({ ...card, rewardTiers: [tier] }).ok).toBe(false);
  });
});

describe("a draft as the admin card form", () => {
  it("fills the page's language and leaves the other for the administrator", () => {
    const { draft: card } = draft("ar-gold-card");
    const input = draftToCardFormInput(card, {
      bankId: "bank_1",
      sourceUrl: "https://bank.example/ar/cards/gold",
    });
    expect(input.text.ar.name).toBe(card.name);
    expect(input.text.en.name).toBe("");
    expect(input.fees.annualFee).toBe("350");
    expect(input.shariaCompliant).toBe("yes");
    // Not yet publishable: the English name and tier condition are still to be written.
    const parsed = parseCardForm(input);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.errors["text.en.name"]).toBe("required");
  });
});
