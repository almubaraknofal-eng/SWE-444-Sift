import { z } from "zod";
import { normalizeSourceUrl } from "./source.js";

const lastSeen = z.iso.datetime().nullable();
const absences = z.int().min(3);
const evidence = z.object({
  version: z.literal(1),
  kind: z.literal("withdrawal"),
  missedRunIds: z.array(z.string().min(1)).max(3),
  lastSourceUrl: z.string().refine((url) => normalizeSourceUrl(url) !== null),
  lastSeenAt: lastSeen.optional(),
  consecutiveAbsences: absences.optional(),
});
const legacyEvidence = z.object({
  version: z.undefined().optional(),
  consecutiveAbsences: absences,
  lastSeenAt: lastSeen,
});

export type WithdrawalPayload = z.output<typeof evidence>;

export function readWithdrawalPayload(
  value: unknown,
  origin: { crawlRunId: string | null; sourceUrl: string },
): WithdrawalPayload | null {
  const current = evidence.safeParse(value);
  if (current.success) return current.data;
  const legacy = legacyEvidence.safeParse(value);
  if (!legacy.success) return null;
  const restored = evidence.safeParse({
    ...legacy.data,
    version: 1,
    kind: "withdrawal",
    missedRunIds: origin.crawlRunId ? [origin.crawlRunId] : [],
    lastSourceUrl: origin.sourceUrl,
  });
  return restored.success ? restored.data : null;
}
