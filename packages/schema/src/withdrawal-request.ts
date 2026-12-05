import { z } from "zod";

export const WITHDRAWAL_ABSENCES_REQUIRED = 3;

const withdrawalEvidence = z.object({
  // Older guard and development seed rows have the same evidence without a version.
  version: z.literal(1).default(1),
  consecutiveAbsences: z.int().min(WITHDRAWAL_ABSENCES_REQUIRED),
  lastSeenAt: z.iso.datetime().nullable(),
});

export function withdrawalPayload(lastSeenAt: Date | null) {
  return withdrawalEvidence.parse({
    version: 1,
    consecutiveAbsences: WITHDRAWAL_ABSENCES_REQUIRED,
    lastSeenAt: lastSeenAt?.toISOString() ?? null,
  });
}

export function readWithdrawalPayload(value: unknown) {
  const result = withdrawalEvidence.safeParse(value);
  return result.success ? result.data : null;
}
