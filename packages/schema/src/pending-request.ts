import { z } from "zod";
import type { ChangeReviewState } from "./change-review.js";
import type { CardFormInput } from "./card-form.js";
import {
  EXTRACTED_SCALAR_FIELDS,
  draftField,
  draftToCardFormInput,
  extractedCardSchema,
  extractedTierSchema,
  type ExtractedCard,
  type ExtractedScalarField,
  type ExtractionLanguage,
  type ExtractionValidation,
} from "./extraction.js";

/**
 * What a pending request stores in `pending_request.payload` (S-45, S-46, S-30, S-32). Written by
 * the worker, read and updated by the admin review screens. Versioned so later shapes can be told
 * apart from this one.
 */
export interface PendingPayload {
  version: 1;
  /** Which extractor produced it, e.g. "openai-compatible:qwen/qwen3-235b-a22b-2507". */
  extractor: string;
  language: ExtractionLanguage;
  /** ISO time of the extraction. */
  extractedAt: string;
  /** The model's response, exactly as received (kept for diagnosis, S-45). */
  raw: string;
  /** The validated draft; null when validation failed (status failed_validation). */
  draft: ExtractedCard | null;
  /** For a failed draft only: the fields that individually passed validation (S-32). */
  salvaged: SalvagedDraft | null;
  /** Fields a publishable card needs that the page did not state: complete by hand. */
  missingFields: string[];
  /** The page text the model read, so the administrator can check it (S-30, S-32). */
  pageText: string;
  /** Other URLs that led to the same page in the same crawl run (S-43). */
  duplicateUrls?: string[];
  /** Found on the bank's first crawl, or on a later re-check (S-37). */
  origin?: "first_crawl" | "recheck";
  /** The administrator's per-field decisions so far (S-30). Saved as they go. */
  review?: ReviewState;
  /** SFT-72 decisions on a canonical diff, independent of new-card extraction review. */
  changeReview?: ChangeReviewState;
}

export type SalvagedDraft = Partial<Omit<ExtractedCard, "fees">> & {
  language: ExtractionLanguage;
  fees: Partial<ExtractedCard["fees"]>;
};

/** Build the payload for one extraction result. */
export function pendingPayload(input: {
  extractor: string;
  language: ExtractionLanguage;
  extractedAt: Date;
  raw: string;
  validation: ExtractionValidation;
  pageText: string;
  duplicateUrls?: string[];
  origin?: "first_crawl" | "recheck";
}): PendingPayload {
  const { validation } = input;
  return {
    version: 1,
    extractor: input.extractor,
    language: input.language,
    extractedAt: input.extractedAt.toISOString(),
    raw: input.raw,
    draft: validation.ok ? validation.draft : null,
    salvaged: validation.ok ? null : salvageDraft(input.raw, input.language),
    missingFields: validation.ok ? validation.missingFields : [],
    pageText: input.pageText,
    ...(input.duplicateUrls?.length ? { duplicateUrls: input.duplicateUrls } : {}),
    ...(input.origin ? { origin: input.origin } : {}),
  };
}

/** Read a stored payload back, or null if it is not one this code understands. */
export function readPendingPayload(value: unknown): PendingPayload | null {
  if (!value || typeof value !== "object") return null;
  const payload = value as Partial<PendingPayload>;
  if (payload.version !== 1 || typeof payload.raw !== "string") return null;
  return payload as PendingPayload;
}

// ─── Salvage (S-32) ─────────────────────────────────────────────────────────

const shape = extractedCardSchema.shape;

/**
 * Whatever a failed response still got right, field by field: each value is checked on its own
 * against the same schema, and only values that pass are kept. Nothing is repaired or coerced.
 * Used to pre-fill the manual form, never to publish.
 */
export function salvageDraft(raw: string, language: ExtractionLanguage): SalvagedDraft {
  const salvaged: SalvagedDraft = { language, fees: {} };
  let value: unknown;
  try {
    const fenced = /^\s*```(?:json)?\s*\n([\s\S]*?)\n\s*```\s*$/i.exec(raw);
    value = JSON.parse(fenced?.[1] ?? raw);
  } catch {
    return salvaged;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return salvaged;
  const record = value as Record<string, unknown>;
  const keep = <K extends keyof typeof shape>(key: K) => {
    const parsed = shape[key].safeParse(record[key]);
    if (parsed.success) (salvaged as Record<string, unknown>)[key] = parsed.data;
  };
  for (const key of [
    "name",
    "bankName",
    "network",
    "rewardType",
    "shariaCompliant",
    "minMonthlyIncome",
    "feeWaiverCondition",
    "eligibility",
    "benefitsDescription",
    "rewardConditions",
  ] as const) {
    if (key in record) keep(key);
  }
  const fees = record.fees;
  if (fees && typeof fees === "object") {
    for (const [key, schema] of Object.entries(shape.fees.shape)) {
      const parsed = schema.safeParse((fees as Record<string, unknown>)[key]);
      if (parsed.success && key in fees)
        (salvaged.fees as Record<string, unknown>)[key] = parsed.data;
    }
  }
  if (Array.isArray(record.rewardTiers)) {
    salvaged.rewardTiers = record.rewardTiers.flatMap((tier) => {
      const parsed = extractedTierSchema.safeParse(tier);
      return parsed.success && !(parsed.data.capPeriod !== null && parsed.data.cap === null)
        ? [parsed.data]
        : [];
    });
  }
  return salvaged;
}

// ─── Field-by-field review (S-30) ───────────────────────────────────────────

export const REVIEW_DECISIONS = ["accept", "edit", "reject"] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];

/** A review key: a scalar field (see EXTRACTED_SCALAR_FIELDS) or one tier, "rewardTiers.<i>". */
export type ReviewKey = ExtractedScalarField | `rewardTiers.${number}`;

export const reviewEntrySchema = z.discriminatedUnion("decision", [
  z.object({ decision: z.literal("accept") }),
  z.object({ decision: z.literal("reject") }),
  z.object({ decision: z.literal("edit"), value: z.string().max(4000) }),
]);
export type ReviewEntry = z.output<typeof reviewEntrySchema>;
export type ReviewState = Partial<Record<ReviewKey, ReviewEntry>>;

const reviewKeySchema = z.union([
  z.enum(EXTRACTED_SCALAR_FIELDS),
  z.string().regex(/^rewardTiers\.(?:0|[1-9]\d?)$/) as z.ZodType<`rewardTiers.${number}`>,
]);

/** Parse a review submitted by the browser. Unknown keys and malformed entries are refused. */
export function parseReviewState(
  value: unknown,
): { ok: true; review: ReviewState } | { ok: false } {
  const parsed = z.record(reviewKeySchema, reviewEntrySchema).safeParse(value);
  if (!parsed.success) return { ok: false };
  return { ok: true, review: parsed.data as ReviewState };
}

/** Every key the review screen asks about for this draft, in display order. */
export function reviewKeys(draft: { rewardTiers?: unknown[] }): ReviewKey[] {
  return [
    ...EXTRACTED_SCALAR_FIELDS,
    ...(draft.rewardTiers ?? []).map((_, i) => `rewardTiers.${i}` as const),
  ];
}

/** Keys with no decision yet. Review is complete when this is empty. */
export function undecidedKeys(draft: { rewardTiers?: unknown[] }, review: ReviewState) {
  return reviewKeys(draft).filter((key) => review[key] === undefined);
}

/** A draft value as the review screen shows it ("" for not stated). */
export function draftValueText(draft: SalvagedDraft | ExtractedCard, key: ExtractedScalarField) {
  const value = draftField(draft as ExtractedCard, key);
  return value === null || value === undefined ? "" : String(value);
}

type FormPath = (input: CardFormInput, value: string, lang: ExtractionLanguage) => void;

const PROSE: Partial<Record<ExtractedScalarField, keyof CardFormInput["text"]["ar"]>> = {
  name: "name",
  feeWaiverCondition: "feeWaiverCondition",
  eligibility: "eligibility",
  benefitsDescription: "benefitsDescription",
  rewardConditions: "rewardConditions",
};

/** Where an edited value goes in the card form. Values are written as the form writes them. */
function formPath(key: ExtractedScalarField): FormPath | null {
  const prose = PROSE[key];
  if (prose)
    return (input, value, lang) => {
      input.text[lang][prose] = value;
    };
  if (key.startsWith("fees.")) {
    const fee = key.slice(5) as keyof CardFormInput["fees"];
    return (input, value) => {
      input.fees[fee] = value;
    };
  }
  switch (key) {
    case "network":
      return (input, value) => {
        input.network = value as CardFormInput["network"];
      };
    case "rewardType":
      return (input, value) => {
        // May be "" (rejected): the card form then refuses to save until one is chosen.
        input.rewardType = value as CardFormInput["rewardType"];
      };
    case "shariaCompliant":
      return (input, value) => {
        input.shariaCompliant = (
          value === "true" ? "yes" : value === "false" ? "no" : value
        ) as CardFormInput["shariaCompliant"];
      };
    case "minMonthlyIncome":
      return (input, value) => {
        input.minMonthlyIncome = value;
      };
    default:
      return null; // bankName: the request's bank is used.
  }
}

/**
 * The card form an administrator finishes and submits after reviewing (S-30 → S-31).
 * Accepted fields keep the extracted value, rejected ones are emptied, edited ones carry the
 * administrator's value. Undecided fields are treated as rejected: nothing reaches the card
 * without a decision. The form is then validated by the usual card form schema on submit.
 */
export function reviewedCardFormInput(
  draft: SalvagedDraft | ExtractedCard,
  review: ReviewState,
  context: { bankId: string; sourceUrl: string },
): CardFormInput {
  const input = draftToCardFormInput(
    {
      ...draft,
      fees: { ...emptyFees(), ...draft.fees },
      rewardTiers: (draft.rewardTiers ?? []).filter(
        (_, i) => review[`rewardTiers.${i}`]?.decision === "accept",
      ),
    } as ExtractedCard,
    context,
  );
  for (const key of EXTRACTED_SCALAR_FIELDS) {
    const entry = review[key];
    const write = formPath(key);
    if (!write) continue;
    if (entry?.decision === "accept") continue;
    // Reject or undecided: the value is not carried. A rejected reward type is left blank, so
    // the card form refuses to save until the administrator chooses one.
    const value =
      entry?.decision === "edit" ? entry.value : key === "shariaCompliant" ? "unknown" : "";
    write(input, value, draft.language);
  }
  return input;
}

function emptyFees(): ExtractedCard["fees"] {
  return {
    annualFee: null,
    issuanceFee: null,
    supplementaryCardFee: null,
    fxMarkupPct: null,
    cashAdvanceFee: null,
    latePaymentFee: null,
  };
}
