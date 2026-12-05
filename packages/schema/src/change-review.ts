import { z } from "zod";
import { diffDrafts, type FieldChange } from "./diff.js";
import { extractedCardSchema, type ExtractedCard } from "./extraction.js";

export const changeDecisionsSchema = z.record(
  z.string(),
  z.object({ decision: z.enum(["unreviewed", "accepted", "rejected"]) }).strict(),
);
export type ChangeDecisions = z.infer<typeof changeDecisionsSchema>;
const storedReviewSchema = z.object({
  baseline: extractedCardSchema,
  changes: z.array(z.object({ field: z.string(), oldValue: z.json(), newValue: z.json() })),
  decisions: changeDecisionsSchema,
  version: z.number().int().nonnegative(),
});
export type ChangeReviewState = z.infer<typeof storedReviewSchema>;
export function readChangeReview(value: unknown): ChangeReviewState | null {
  const parsed = storedReviewSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Keep the original published baseline and the exact canonical diff being reviewed. */
export function newChangeReview(baseline: ExtractedCard, draft: ExtractedCard): ChangeReviewState {
  return {
    baseline,
    changes: diffDrafts(baseline, draft) as ChangeReviewState["changes"],
    decisions: {},
    version: 0,
  };
}

/** Spend-band ordinals can change after another tier is accepted or removed. */
export function changeSignature(change: FieldChange): string {
  return stableChangeValue([
    change.field.replace(/#\d+(?=\])/g, ""),
    change.oldValue,
    change.newValue,
  ]);
}
/** JSON object insertion order is not semantic, including tiers parsed back from JSONB. */
export function stableChangeValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableChangeValue).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, v]) => `${JSON.stringify(key)}:${stableChangeValue(v)}`)
      .join(",")}}`;
  return JSON.stringify(value);
}
