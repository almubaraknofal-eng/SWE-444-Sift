import assert from "node:assert/strict";
import test from "node:test";
import type { RecordExtractionInput } from "@sift/db";
import { createExtractor, type ModelClient } from "./extractor.js";
import { extractAndRecord } from "./record.js";

const client = (answer: string): ModelClient => ({ id: "fake", complete: async () => answer });
const page = {
  url: "https://bank.example/cards/gold",
  html: '<html lang="en"><body><h1>Gold</h1><p>Annual fee SAR 100</p></body></html>',
};
const valid = JSON.stringify({
  language: "en",
  isCardPage: true,
  name: "Gold",
  bankName: null,
  network: null,
  rewardType: null,
  shariaCompliant: null,
  minMonthlyIncome: null,
  fees: {
    annualFee: 100,
    issuanceFee: null,
    supplementaryCardFee: null,
    fxMarkupPct: null,
    cashAdvanceFee: null,
    latePaymentFee: null,
  },
  feeWaiverCondition: null,
  rewardTiers: [],
  eligibility: null,
  benefitsDescription: null,
  rewardConditions: null,
});

async function run(answer: string) {
  const calls: RecordExtractionInput[] = [];
  await extractAndRecord(page, createExtractor(client(answer)), {
    bankId: "bank_1",
    crawlRunId: "run_1",
    now: () => new Date("2026-12-05T12:00:00Z"),
    record: async (input) => {
      calls.push(input);
      return {
        recorded: true,
        id: "req_1",
        status: input.validationErrors ? "failed_validation" : "pending",
      };
    },
  });
  const [input] = calls;
  assert.ok(input && calls.length === 1);
  return input;
}

test("a valid draft is recorded as pending, flagged with what is missing", async () => {
  const input = await run(valid);
  assert.equal(input.validationErrors, null);
  assert.equal(input.payload.draft?.name, "Gold");
  assert.deepEqual(input.payload.missingFields, ["rewardType"]);
  assert.equal(input.crawlRunId, "run_1");
  assert.equal(input.payload.extractedAt, "2026-12-05T12:00:00.000Z");
  assert.match(input.payload.pageText, /Annual fee SAR 100/);
});

test("a response that fails validation is never a draft, and its raw text is kept", async () => {
  const bad = valid.replace('"annualFee":100', '"annualFee":"100 SAR"');
  const input = await run(bad);
  assert.equal(input.payload.draft, null);
  assert.equal(input.payload.raw, bad);
  assert.match(input.validationErrors?.join("\n") ?? "", /^fees\.annualFee: /m);
  assert.equal(input.payload.salvaged?.name, "Gold", "what passed pre-fills the manual form");
});
