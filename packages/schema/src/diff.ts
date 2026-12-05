import {
  EXTRACTED_SCALAR_FIELDS,
  draftField,
  type ExtractedCard,
  type ExtractedTier,
} from "./extraction.js";

/**
 * Canonical normalisation and semantic diff of two drafts of the same card (SFT-71, S-50).
 *
 * Two extractions of an unchanged page can differ in form without differing in meaning: tiers in
 * another order, 1.5 against 1.50, a doubled space, a different Unicode form of the same Arabic
 * letter. Normalising first means only a real change in what the bank publishes is reported, so
 * the review queue is not flooded with false changes.
 */

/** Rates and amounts are compared at this many decimal places. */
export const COMPARE_DECIMALS = 4;

/** Round a published figure for comparison; null stays null ("not stated" is not 0). */
export function roundFigure(value: number | null): number | null {
  if (value === null) return null;
  const factor = 10 ** COMPARE_DECIMALS;
  // Add a tiny epsilon in the value's direction so 1.00005 rounds the same way on every machine.
  return Math.round(value * factor + Math.sign(value) * 1e-9) / factor;
}

/** Prose compared by meaning-preserving form only: Unicode NFKC, collapsed spaces, trimmed. */
export function normaliseText(value: string | null): string | null {
  if (value === null) return null;
  const text = value.normalize("NFKC").replace(/\s+/gu, " ").trim();
  return text === "" ? null : text;
}

function normaliseTier(tier: ExtractedTier): ExtractedTier {
  return {
    ...tier,
    rate: roundFigure(tier.rate) ?? tier.rate,
    cap: roundFigure(tier.cap),
    minSpend: roundFigure(tier.minSpend),
    condition: normaliseText(tier.condition),
  };
}

/** The identity of a tier on a page: what it rewards, on what, in which unit. */
export function tierKey(tier: Pick<ExtractedTier, "spendingCategory" | "rewardType" | "rateUnit">) {
  return `${tier.spendingCategory}/${tier.rewardType}/${tier.rateUnit}`;
}

/** A total, deterministic order: by key, then by the tier's values (numbers as numbers). */
function compareTiers(a: ExtractedTier, b: ExtractedTier): number {
  const num = (x: number | null, y: number | null) => (x ?? -1) - (y ?? -1);
  const str = (x: string | null, y: string | null) => (x ?? "").localeCompare(y ?? "", "en");
  return (
    str(tierKey(a), tierKey(b)) ||
    num(a.minSpend, b.minSpend) ||
    num(a.rate, b.rate) ||
    num(a.cap, b.cap) ||
    str(a.capPeriod, b.capPeriod) ||
    str(a.condition, b.condition)
  );
}

/** The canonical form of a draft: rounded figures, normalised text, tiers in a fixed order. */
export function normaliseDraft(draft: ExtractedCard): ExtractedCard {
  const fees = Object.fromEntries(
    Object.entries(draft.fees).map(([key, value]) => [key, roundFigure(value)]),
  ) as ExtractedCard["fees"];
  return {
    ...draft,
    name: normaliseText(draft.name),
    bankName: normaliseText(draft.bankName),
    minMonthlyIncome: roundFigure(draft.minMonthlyIncome),
    fees,
    feeWaiverCondition: normaliseText(draft.feeWaiverCondition),
    eligibility: normaliseText(draft.eligibility),
    benefitsDescription: normaliseText(draft.benefitsDescription),
    rewardConditions: normaliseText(draft.rewardConditions),
    rewardTiers: draft.rewardTiers.map(normaliseTier).sort(compareTiers),
  };
}

export interface FieldChange {
  /** A dotted field, e.g. "fees.annualFee", or "rewardTiers[dining/cashback/percent].rate". */
  field: string;
  oldValue: unknown;
  newValue: unknown;
}

/** Fields that are not part of what the bank publishes about the card. */
const NOT_COMPARED = new Set(["bankName"]);

/**
 * What changed between two drafts of the same card page, after normalising both. An empty list
 * means the page says the same thing. Each change names the field, the old and the new value.
 */
export function diffDrafts(before: ExtractedCard, after: ExtractedCard): FieldChange[] {
  const a = normaliseDraft(before);
  const b = normaliseDraft(after);
  const changes: FieldChange[] = [];
  for (const field of EXTRACTED_SCALAR_FIELDS) {
    if (NOT_COMPARED.has(field)) continue;
    const [oldValue, newValue] = [draftField(a, field), draftField(b, field)];
    if (oldValue !== newValue) changes.push({ field, oldValue, newValue });
  }
  changes.push(...diffTiers(a.rewardTiers, b.rewardTiers));
  return changes;
}

const TIER_FIELDS = ["rate", "cap", "capPeriod", "minSpend", "condition"] as const;

/**
 * Tiers are matched by their key (category/reward/unit). Where a page has several tiers with the
 * same key (e.g. spend bands), they are matched in canonical order, so a band that moved in the
 * list is not a change. An unmatched tier is reported as added or removed, whole.
 */
function diffTiers(before: ExtractedTier[], after: ExtractedTier[]): FieldChange[] {
  const group = (tiers: ExtractedTier[]) => {
    const map = new Map<string, ExtractedTier[]>();
    for (const tier of tiers) map.set(tierKey(tier), [...(map.get(tierKey(tier)) ?? []), tier]);
    return map;
  };
  const [ga, gb] = [group(before), group(after)];
  const keys = [...new Set([...ga.keys(), ...gb.keys()])].sort();
  const changes: FieldChange[] = [];
  for (const key of keys) {
    const [ta, tb] = [ga.get(key) ?? [], gb.get(key) ?? []];
    const several = Math.max(ta.length, tb.length) > 1;
    for (let i = 0; i < Math.max(ta.length, tb.length); i++) {
      const label = several ? `rewardTiers[${key}#${i + 1}]` : `rewardTiers[${key}]`;
      const [x, y] = [ta[i], tb[i]];
      if (!x || !y) {
        changes.push({ field: label, oldValue: x ?? null, newValue: y ?? null });
        continue;
      }
      for (const field of TIER_FIELDS) {
        if (x[field] !== y[field])
          changes.push({ field: `${label}.${field}`, oldValue: x[field], newValue: y[field] });
      }
    }
  }
  return changes;
}
