import { expect, it } from "vitest";
import { readWithdrawalPayload, withdrawalPayload } from "../src/withdrawal-request.js";

it("reads current and legacy evidence, including an unknown last sighting", () => {
  const at = "2026-12-01T07:00:00.000Z";
  expect(readWithdrawalPayload(withdrawalPayload(new Date(at)))).toEqual({
    version: 1,
    consecutiveAbsences: 3,
    lastSeenAt: at,
  });
  expect(
    readWithdrawalPayload({ consecutiveAbsences: 3, lastSeenAt: null, reason: "Legacy seed" }),
  ).toEqual({ version: 1, consecutiveAbsences: 3, lastSeenAt: null });
});

it("refuses insufficient absences, an invalid date, and an unknown contract version", () => {
  const valid = withdrawalPayload(null);
  for (const invalid of [
    { ...valid, consecutiveAbsences: 2 },
    { ...valid, lastSeenAt: "not a date" },
    { ...valid, version: 2 },
  ])
    expect(readWithdrawalPayload(invalid)).toBeNull();
});
