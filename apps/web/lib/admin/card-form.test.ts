import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  CAP_PERIODS,
  CARD_FORM_ERROR_CODES,
  CARD_NETWORKS,
  CARD_REWARD_TYPES,
  RATE_UNITS,
  SPENDING_CATEGORIES,
  emptyCardForm,
  emptyTier,
  parseCardForm,
  type CardFormInput,
} from "@sift/schema";
import type { CapPeriod, CardNetwork, RateUnit, RewardType, SpendingCategory } from "@sift/db";
import ar from "@/messages/ar.json";
import en from "@/messages/en.json";

// The shared schema keeps its own copies of the database enums; fail the build if they drift.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const enumsInStep: [
  Same<(typeof CARD_REWARD_TYPES)[number], RewardType>,
  Same<(typeof CARD_NETWORKS)[number], CardNetwork>,
  Same<(typeof SPENDING_CATEGORIES)[number], SpendingCategory>,
  Same<(typeof RATE_UNITS)[number], RateUnit>,
  Same<(typeof CAP_PERIODS)[number], CapPeriod>,
] = [true, true, true, true, true];

function validCard(): CardFormInput {
  const card = emptyCardForm();
  card.bankId = "bank_1";
  card.sourceUrl = "https://www.bank.example/cards/gold";
  card.text.ar.name = "بطاقة ذهبية";
  card.text.en.name = "Gold Card";
  return card;
}

describe("parseCardForm", () => {
  it("accepts a minimal card, turning empty amounts into null (not 0)", () => {
    expect(enumsInStep.every(Boolean)).toBe(true);
    const card = validCard();
    card.fees.annualFee = "0";
    const result = parseCardForm(card);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.values.fees.annualFee).toBe(0);
    expect(result.values.fees.issuanceFee).toBeNull();
    expect(result.values.minMonthlyIncome).toBeNull();
    expect(result.values.shariaCompliant).toBeNull();
    expect(result.values.text.en.benefitsDescription).toBeNull();
  });

  it("cannot be saved with the Arabic or the English name empty", () => {
    const card = validCard();
    card.text.ar.name = "  ";
    expect(parseCardForm(card)).toEqual({ ok: false, errors: { "text.ar.name": "required" } });
    const other = validCard();
    other.text.en.name = "";
    expect(parseCardForm(other)).toEqual({ ok: false, errors: { "text.en.name": "required" } });
  });

  it("refuses prose written in one language only, and says which language is missing", () => {
    const card = validCard();
    card.text.en.benefitsDescription = "2% back on groceries";
    expect(parseCardForm(card)).toEqual({
      ok: false,
      errors: { "text.ar.benefitsDescription": "missingTranslation" },
    });
  });

  it("reports one error code per field, not one generic failure", () => {
    const card = validCard();
    card.bankId = "";
    card.fees.annualFee = "-5";
    card.minMonthlyIncome = "lots";
    const result = parseCardForm(card);
    expect(result).toEqual({
      ok: false,
      errors: {
        bankId: "required",
        "fees.annualFee": "invalidAmount",
        minMonthlyIncome: "invalidAmount",
      },
    });
  });

  it("validates each reward tier field by field", () => {
    const card = validCard();
    const tier = emptyTier();
    tier.condition.en = "On groceries";
    card.tiers = [tier];
    expect(parseCardForm(card)).toEqual({
      ok: false,
      errors: { "tiers.0.rate": "required", "tiers.0.condition.ar": "required" },
    });
  });

  it("refuses a cap period on a tier that has no cap", () => {
    const card = validCard();
    card.tiers = [
      { ...emptyTier(), rate: "2", capPeriod: "monthly", condition: { ar: "شرط", en: "Rule" } },
    ];
    expect(parseCardForm(card)).toEqual({
      ok: false,
      errors: { "tiers.0.capPeriod": "capPeriodWithoutCap" },
    });
  });

  it.each([
    ["1.5", 1.5],
    [" 1.50 ", 1.5],
    ["1.05", 1.05],
  ] as const)("reads the submitted rate %j as %s percent", (rate, expected) => {
    const card = validCard();
    card.tiers = [{ ...emptyTier(), rate, condition: { ar: "على المشتريات", en: "On purchases" } }];

    expect(parseCardForm(card)).toMatchObject({
      ok: true,
      values: { tiers: [{ rate: expected, rateUnit: "percent" }] },
    });
  });

  it("keeps tiers in the order given", () => {
    const card = validCard();
    card.tiers = [1, 2, 3].map((n) => ({
      ...emptyTier(),
      rate: String(n),
      condition: { ar: `شرط ${n}`, en: `Condition ${n}` },
    }));
    const result = parseCardForm(card);
    expect(result.ok && result.values.tiers.map((t) => t.rate)).toEqual([1, 2, 3]);
  });

  it("has a message for every error code in both languages", () => {
    for (const code of CARD_FORM_ERROR_CODES) {
      expect(en.admin.cards.form.errors[code].trim(), code).not.toBe("");
      expect(ar.admin.cards.form.errors[code].trim(), code).not.toBe("");
    }
  });
});

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  saveCard: vi.fn(),
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT ${to}`);
  }),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/guards", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/guards")>("@/lib/auth/guards");
  return { AccessDenied: actual.AccessDenied, requireAdmin: mocks.requireAdmin };
});
vi.mock("@/lib/auth/server", () => ({ auth: vi.fn() }));
vi.mock("@/lib/admin/cards", () => ({ saveCard: mocks.saveCard }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));

const { saveCardAction } = await import("@/app/[locale]/admin/(area)/cards/actions");
const { AccessDenied } = await import("@/lib/auth/guards");

function form(payload: unknown, intent: "draft" | "publish" = "draft") {
  const f = new FormData();
  f.set("payload", JSON.stringify(payload));
  f.set("intent", intent);
  return f;
}

describe("saveCardAction", () => {
  beforeEach(() => vi.clearAllMocks());

  it("re-checks the administrator role on the server for every save", async () => {
    mocks.requireAdmin.mockRejectedValue(new AccessDenied(403));
    expect(
      await saveCardAction("en", null, { errors: {}, formError: null }, form(validCard())),
    ).toEqual({ errors: {}, formError: "forbidden" });
    expect(mocks.saveCard).not.toHaveBeenCalled();
  });

  it("returns field errors without touching the database when the card is invalid", async () => {
    mocks.requireAdmin.mockResolvedValue({ id: "a", email: null, role: "admin" });
    const card = validCard();
    card.text.en.name = "";
    const state = await saveCardAction("en", null, { errors: {}, formError: null }, form(card));
    expect(state).toEqual({ errors: { "text.en.name": "required" }, formError: "invalid" });
    expect(mocks.saveCard).not.toHaveBeenCalled();
  });

  it("passes the publish intent on, and shows a refused publication on the source field", async () => {
    mocks.requireAdmin.mockResolvedValue({ id: "a", email: null, role: "admin" });
    mocks.saveCard.mockResolvedValue({ ok: false, errors: { sourceUrl: "notOfficialSource" } });
    const state = await saveCardAction(
      "ar",
      "card_1",
      { errors: {}, formError: null },
      form(validCard(), "publish"),
    );
    expect(mocks.saveCard).toHaveBeenCalledWith("card_1", expect.any(Object), true);
    expect(state).toEqual({ errors: { sourceUrl: "notOfficialSource" }, formError: "invalid" });
  });

  it("goes back to the card list after a successful save", async () => {
    mocks.requireAdmin.mockResolvedValue({ id: "a", email: null, role: "admin" });
    mocks.saveCard.mockResolvedValue({ ok: true, cardId: "card_9" });
    await expect(
      saveCardAction("en", null, { errors: {}, formError: null }, form(validCard())),
    ).rejects.toThrow("REDIRECT /en/admin/cards?saved=card_9");
    expect(mocks.saveCard).toHaveBeenCalledWith(null, expect.any(Object), false);
  });
});
