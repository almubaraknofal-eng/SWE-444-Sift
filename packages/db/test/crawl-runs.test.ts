/**
 * SFT-70: one running crawl per bank, stale runs are closed, a finished run keeps its record.
 * Needs a migrated PostgreSQL (CI's throwaway database); skipped without DATABASE_URL.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import { finishCrawlRun, startCrawlRun, STALE_RUN_MS } from "../src/crawl-runs.js";

const skip = process.env.DATABASE_URL ? false : "DATABASE_URL not set (needs a migrated database)";

test("crawl runs", { skip }, async (t) => {
  const db = new PrismaClient();
  const tag = randomUUID().slice(0, 8);
  const bank = await db.bank.create({
    data: {
      slug: `runs-${tag}`,
      nameAr: "بنك",
      nameEn: `Runs ${tag}`,
      homepageUrl: `https://runs-${tag}.example/`,
    },
  });
  const t0 = new Date("2026-12-01T00:00:00Z");
  try {
    await t.test("a second run for a bank is refused while the first is running", async () => {
      const first = await startCrawlRun(bank.id, "scheduled", { now: t0 }, db);
      assert.ok(first.started);
      const second = await startCrawlRun(
        bank.id,
        "scheduled",
        { now: new Date(t0.getTime() + 60_000) },
        db,
      );
      assert.deepEqual(second, { started: false, reason: "already_running", runId: first.runId });
      // Even straight past the application check, the database refuses a second running row.
      await assert.rejects(
        db.crawlRun.create({ data: { bankId: bank.id, trigger: "manual", status: "running" } }),
        (error: { code?: string }) => error.code === "P2002",
      );
    });

    await t.test(
      "a run left running by a dead worker is closed, and a new one starts",
      async () => {
        const later = new Date(t0.getTime() + STALE_RUN_MS + 1);
        const next = await startCrawlRun(bank.id, "scheduled", { now: later }, db);
        assert.ok(next.started && next.closedStaleRunId);
        const stale = await db.crawlRun.findUniqueOrThrow({ where: { id: next.closedStaleRunId } });
        assert.equal(stale.status, "failed");
        assert.match(stale.error ?? "", /Abandoned/);
      },
    );

    await t.test("a finished run keeps its counts and errors with their URLs", async () => {
      const running = await db.crawlRun.findFirstOrThrow({
        where: { bankId: bank.id, status: "running" },
      });
      await finishCrawlRun(
        running.id,
        {
          status: "succeeded",
          pagesFetched: 12,
          candidatesFound: 4,
          cardsFound: 4,
          requestsCreated: 3,
          errors: [{ url: `https://runs-${tag}.example/x`, detail: "HTTP 500" }],
        },
        db,
      );
      const run = await db.crawlRun.findUniqueOrThrow({ where: { id: running.id } });
      assert.equal(run.status, "succeeded");
      assert.ok(run.finishedAt);
      assert.deepEqual(
        [run.pagesFetched, run.candidatesFound, run.requestsCreated, run.errorCount],
        [12, 4, 3, 1],
      );
      assert.deepEqual(run.errors, [{ url: `https://runs-${tag}.example/x`, detail: "HTTP 500" }]);
      await assert.rejects(
        finishCrawlRun(
          running.id,
          {
            status: "failed",
            pagesFetched: 0,
            candidatesFound: 0,
            cardsFound: 0,
            requestsCreated: 0,
            errors: [],
          },
          db,
        ),
        /not running/,
      );
      // With nothing running, the bank can be crawled again.
      assert.ok((await startCrawlRun(bank.id, "manual", {}, db)).started);
    });
  } finally {
    await db.crawlRun.deleteMany({ where: { bankId: bank.id } });
    await db.bank.delete({ where: { id: bank.id } });
    await db.$disconnect();
  }
});
