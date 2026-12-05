import type { MessageKey } from "@/lib/i18n";

/**
 * Which approved changes are worth an email (S-54, design decision 2, agreed 22 Sep 2026):
 * the seven fee fields, reward rate, reward cap, eligibility, Sharia status, and withdrawal.
 * A reworded benefit description or a corrected typo sends nothing.
 *
 * Field names are the dotted paths card_change shares with card_field_source
 * (packages/db/SCHEMA.md): "fee.annual_fee", "card.sharia_compliant", "reward_tier.0.rate",
 * "card_translation.ar.eligibility".
 */

export type ValueKind = "sar" | "percent" | "boolean" | "text" | "rate" | "number" | "status";

export interface MaterialField {
  /** Message key for the field's label in the email. */
  label: MessageKey;
  kind: ValueKind;
  /** For reward tiers: the tier's sort_order (shown to people as sort_order + 1). */
  tier?: number;
  /** For prose fields: only the matching locale's digest shows the change. */
  locale?: "ar" | "en";
}

const FEES: Record<string, MaterialField> = {
  "fee.annual_fee": { label: "email.fields.annualFee", kind: "sar" },
  "fee.issuance_fee": { label: "email.fields.issuanceFee", kind: "sar" },
  "fee.supplementary_card_fee": { label: "email.fields.supplementaryCardFee", kind: "sar" },
  "fee.fx_markup_pct": { label: "email.fields.fxMarkup", kind: "percent" },
  "fee.cash_advance_fee": { label: "email.fields.cashAdvanceFee", kind: "sar" },
  "fee.late_payment_fee": { label: "email.fields.latePaymentFee", kind: "sar" },
};

const CARD: Record<string, MaterialField> = {
  "card.min_monthly_income": { label: "email.fields.minIncome", kind: "sar" },
  "card.sharia_compliant": { label: "email.fields.sharia", kind: "boolean" },
  "card.status": { label: "email.fields.status", kind: "status" },
};

/** The material field for a card_change field name, or null when the change is not material. */
export function materialField(fieldName: string): MaterialField | null {
  const direct = FEES[fieldName] ?? CARD[fieldName];
  if (direct) return direct;

  const tier = /^reward_tier\.(\d+)\.(rate|cap)$/.exec(fieldName);
  if (tier) {
    const index = Number(tier[1]);
    return tier[2] === "rate"
      ? { label: "email.fields.rewardRate", kind: "rate", tier: index }
      : { label: "email.fields.rewardCap", kind: "number", tier: index };
  }

  const prose = /^card_translation\.(ar|en)\.(eligibility|fee_waiver_condition)$/.exec(fieldName);
  if (prose) {
    const locale = prose[1] as "ar" | "en";
    return prose[2] === "eligibility"
      ? { label: "email.fields.eligibility", kind: "text", locale }
      : { label: "email.fields.feeWaiver", kind: "text", locale };
  }
  return null;
}

export function isMaterial(fieldName: string): boolean {
  return materialField(fieldName) !== null;
}
