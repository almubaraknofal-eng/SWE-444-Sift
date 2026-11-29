import { z } from "zod";

/**
 * The card listing an administrator creates or edits (SFT-45), validated once here and used by
 * the admin form today and by the extraction pipeline later (SFT-56).
 *
 * Every error message is a CODE (see CardFormErrorCode), never prose: the web app shows it in
 * the administrator's locale, next to the field it belongs to.
 */

// Same values as the Prisma enums in packages/db (apps/web checks they stay in step).
export const CARD_REWARD_TYPES = ["cashback", "points", "miles", "none"] as const;
export const CARD_NETWORKS = ["visa", "mastercard", "amex", "mada", "unionpay"] as const;
export const SPENDING_CATEGORIES = [
  "general",
  "dining",
  "groceries",
  "fuel",
  "travel",
  "airlines",
  "hotels",
  "online",
  "international",
  "entertainment",
  "shopping",
  "utilities",
  "education",
  "healthcare",
  "other",
] as const;
export const RATE_UNITS = ["percent", "points_per_sar", "miles_per_sar"] as const;
export const CAP_PERIODS = ["per_transaction", "monthly", "quarterly", "yearly"] as const;
export const SHARIA_CHOICES = ["yes", "no", "unknown"] as const;

/** The six fee amounts. The seventh fee field, the waiver condition, is prose (per locale). */
export const FEE_FIELDS = [
  "annualFee",
  "issuanceFee",
  "supplementaryCardFee",
  "fxMarkupPct",
  "cashAdvanceFee",
  "latePaymentFee",
] as const;

/** Prose fields, written once per locale. `name` is required; the rest are optional. */
export const CARD_TEXT_FIELDS = [
  "name",
  "benefitsDescription",
  "rewardConditions",
  "eligibility",
  "feeWaiverCondition",
] as const;

export const CARD_FORM_ERROR_CODES = [
  "required",
  "invalidChoice",
  "invalidUrl",
  "invalidAmount",
  "invalidRate",
  "tooLong",
  "missingTranslation",
  "capPeriodWithoutCap",
  "notOfficialSource",
  "duplicateCard",
] as const;
export type CardFormErrorCode = (typeof CARD_FORM_ERROR_CODES)[number];

const MAX_AMOUNT = 1_000_000_000;

/** An optional amount typed into the form: "" = not published (NULL, never 0). */
const amount = z
  .string()
  .trim()
  .transform((value, ctx) => {
    if (value === "") return null;
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > MAX_AMOUNT) {
      ctx.addIssue({ code: "custom", message: "invalidAmount" });
      return z.NEVER;
    }
    return parsed;
  });

const requiredRate = z
  .string()
  .trim()
  .transform((value, ctx) => {
    const parsed = Number(value);
    if (value === "") {
      ctx.addIssue({ code: "custom", message: "required" });
      return z.NEVER;
    }
    if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 1_000_000) {
      ctx.addIssue({ code: "custom", message: "invalidRate" });
      return z.NEVER;
    }
    return parsed;
  });

const choice = <T extends readonly [string, ...string[]]>(values: T) =>
  z.enum(values, { error: "invalidChoice" });

/** Optional prose: trimmed, "" becomes null. */
const prose = z
  .string()
  .trim()
  .max(4000, { error: "tooLong" })
  .transform((value) => (value === "" ? null : value));

const textBlock = z.object({
  name: z.string().trim().min(1, { error: "required" }).max(200, { error: "tooLong" }),
  benefitsDescription: prose,
  rewardConditions: prose,
  eligibility: prose,
  feeWaiverCondition: prose,
});

const tier = z
  .object({
    rewardType: choice(CARD_REWARD_TYPES),
    spendingCategory: choice(SPENDING_CATEGORIES),
    rate: requiredRate,
    rateUnit: choice(RATE_UNITS),
    cap: amount,
    capPeriod: z
      .union([z.literal(""), choice(CAP_PERIODS)])
      .transform((v) => (v === "" ? null : v)),
    minSpend: amount,
    condition: z.object({
      ar: z.string().trim().min(1, { error: "required" }).max(1000, { error: "tooLong" }),
      en: z.string().trim().min(1, { error: "required" }).max(1000, { error: "tooLong" }),
    }),
  })
  .superRefine((value, ctx) => {
    if (value.capPeriod !== null && value.cap === null)
      ctx.addIssue({ code: "custom", path: ["capPeriod"], message: "capPeriodWithoutCap" });
  });

export const cardFormSchema = z
  .object({
    bankId: z.string().trim().min(1, { error: "required" }),
    sourceUrl: z.string().trim().min(1, { error: "required" }).max(2048, { error: "tooLong" }),
    rewardType: choice(CARD_REWARD_TYPES),
    network: z
      .union([z.literal(""), choice(CARD_NETWORKS)])
      .transform((v) => (v === "" ? null : v)),
    shariaCompliant: choice(SHARIA_CHOICES).transform((v) =>
      v === "unknown" ? null : v === "yes",
    ),
    minMonthlyIncome: amount,
    fees: z.object({
      annualFee: amount,
      issuanceFee: amount,
      supplementaryCardFee: amount,
      fxMarkupPct: amount,
      cashAdvanceFee: amount,
      latePaymentFee: amount,
    }),
    text: z.object({ ar: textBlock, en: textBlock }),
    tiers: z.array(tier).max(30),
  })
  .superRefine((value, ctx) => {
    // Never half-translated: an optional prose field filled in one language must be filled in
    // the other too. (The name is required in both, above.)
    for (const field of CARD_TEXT_FIELDS) {
      if (field === "name") continue;
      const ar = value.text.ar[field];
      const en = value.text.en[field];
      if (ar !== null && en === null)
        ctx.addIssue({
          code: "custom",
          path: ["text", "en", field],
          message: "missingTranslation",
        });
      if (en !== null && ar === null)
        ctx.addIssue({
          code: "custom",
          path: ["text", "ar", field],
          message: "missingTranslation",
        });
    }
  });

/** What the form sends (every value a string, as typed). */
export type CardFormInput = z.input<typeof cardFormSchema>;
/** The validated card: amounts are numbers or null, prose is text or null. */
export type CardFormValues = z.output<typeof cardFormSchema>;

/** Per-field errors keyed by dotted path, e.g. "text.en.name" or "tiers.2.rate". */
export type CardFormErrors = Record<string, CardFormErrorCode>;

function isErrorCode(value: string): value is CardFormErrorCode {
  return (CARD_FORM_ERROR_CODES as readonly string[]).includes(value);
}

/** Validate a submitted card. Returns the clean values, or one error code per field. */
export function parseCardForm(
  input: unknown,
): { ok: true; values: CardFormValues } | { ok: false; errors: CardFormErrors } {
  const result = cardFormSchema.safeParse(input);
  if (result.success) return { ok: true, values: result.data };
  const errors: CardFormErrors = {};
  for (const issue of result.error.issues) {
    const path = issue.path.join(".");
    if (errors[path]) continue;
    // Anything unexpected (a missing key, a wrong type) is reported as an invalid choice.
    errors[path] = isErrorCode(issue.message) ? issue.message : "invalidChoice";
  }
  return { ok: false, errors };
}

/** An empty card for the "new card" form. */
export function emptyCardForm(): CardFormInput {
  const text = {
    name: "",
    benefitsDescription: "",
    rewardConditions: "",
    eligibility: "",
    feeWaiverCondition: "",
  };
  return {
    bankId: "",
    sourceUrl: "",
    rewardType: "cashback",
    network: "",
    shariaCompliant: "unknown",
    minMonthlyIncome: "",
    fees: {
      annualFee: "",
      issuanceFee: "",
      supplementaryCardFee: "",
      fxMarkupPct: "",
      cashAdvanceFee: "",
      latePaymentFee: "",
    },
    text: { ar: { ...text }, en: { ...text } },
    tiers: [],
  };
}

/** An empty reward tier, for the form's "Add tier" button. */
export function emptyTier(): CardFormInput["tiers"][number] {
  return {
    rewardType: "cashback",
    spendingCategory: "general",
    rate: "",
    rateUnit: "percent",
    cap: "",
    capPeriod: "",
    minSpend: "",
    condition: { ar: "", en: "" },
  };
}
