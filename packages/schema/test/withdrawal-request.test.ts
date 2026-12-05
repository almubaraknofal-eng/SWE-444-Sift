import { expect, it } from "vitest";
import { readWithdrawalPayload } from "../src/withdrawal-request.js";

const origin = { crawlRunId: "third", sourceUrl: "https://bank.example/gold" };

it("keeps existing review evidence and reads legacy absence records", () => {
  const merged = {
    version: 1,
    kind: "withdrawal",
    missedRunIds: ["third", "second", "first"],
    lastSourceUrl: origin.sourceUrl,
  };
  expect(readWithdrawalPayload(merged, origin)).toEqual(merged);
  expect(readWithdrawalPayload({ consecutiveAbsences: 3, lastSeenAt: null }, origin)).toEqual({
    ...merged,
    missedRunIds: ["third"],
    consecutiveAbsences: 3,
    lastSeenAt: null,
  });
});

it("rejects malformed evidence and unrecognised versions", () => {
  expect(
    readWithdrawalPayload({ consecutiveAbsences: 3, lastSeenAt: "invalid" }, origin),
  ).toBeNull();
  expect(
    readWithdrawalPayload({ version: 2, consecutiveAbsences: 3, lastSeenAt: null }, origin),
  ).toBeNull();
});
