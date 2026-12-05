/**
 * SFT-70: one running crawl per bank, stale runs are closed, a finished run keeps its record.
 * Needs a migrated PostgreSQL (CI's throwaway database); skipped without DATABASE_URL.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import {
  countCrawlRuns,
  findCrawlRunRecord,
  finishCrawlRun,
  listCrawlRuns,
  startCrawlRun,
  STALE_RUN_MS,
} from "../src/crawl-runs.js";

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

test(
  "history pages and comparisons use stored results from the correct bank",
  { skip },
  async () => {
    const db = new PrismaClient();
    const tag = randomUUID().slice(0, 8);
    const bankIds: string[] = [];
    try {
      for (const name of ["First", "Second"]) {
        const bank = await db.bank.create({
          data: {
            slug: `history-${name.toLowerCase()}-${tag}`,
            nameAr: "بنك",
            nameEn: name,
            homepageUrl: "https://bank.example",
          },
        });
        bankIds.push(bank.id);
      }
      const [first, second] = bankIds;
      assert.ok(first && second);
      const at = (hour: number) => new Date(Date.UTC(2099, 0, 1, hour));
      async function create(
        bankId: string,
        hour: number,
        status: "succeeded" | "failed" | "aborted_guard",
      ) {
        return db.crawlRun.create({
          data: {
            bankId,
            status,
            trigger: "scheduled",
            startedAt: at(hour),
            finishedAt: at(hour + 1),
          },
        });
      }
      const initial = await create(first, 1, "succeeded");
      const previous = await create(first, 3, "succeeded");
      await create(first, 4, "failed");
      await create(first, 5, "aborted_guard");
      await create(second, 6, "succeeded");
      const opened = await startCrawlRun(first, "scheduled", { now: at(7) }, db);
      assert.ok(opened.started);
      const errors = [{ url: "https://bank.example/cards", detail: "HTTP 503" }];
      await finishCrawlRun(
        opened.runId,
        {
          status: "failed",
          pagesFetched: 8,
          candidatesFound: 3,
          requestsCreated: 1,
          cardsFound: 9,
          errors,
          error: "Crawl stopped",
          now: at(8),
        },
        db,
      );
      const later = await create(first, 9, "succeeded");

      assert.ok((await countCrawlRuns(db)) >= 7);
      const [summary] = await listCrawlRuns({ offset: 1, limit: 1 }, db);
      assert.equal((await listCrawlRuns({ offset: 0, limit: 1 }, db))[0]?.id, later.id);
      assert.deepEqual(summary, {
        id: opened.runId,
        bankId: first,
        bank: { nameAr: "بنك", nameEn: "First" },
        startedAt: at(7),
        finishedAt: at(8),
        status: "failed",
        pagesFetched: 8,
        candidatesFound: 3,
        requestsCreated: 1,
        errorCount: 1,
      });
      const detail = await findCrawlRunRecord(opened.runId, db);
      assert.equal(detail?.error, "Crawl stopped");
      assert.deepEqual(detail?.errors, errors);
      assert.equal(detail?.previous?.id, previous.id);
      assert.equal((await findCrawlRunRecord(initial.id, db))?.previous, null);
      assert.equal(await findCrawlRunRecord("missing", db), null);
      await db.crawlRun.update({
        where: { id: opened.runId },
        data: { errors: [null, { url: "missing detail" }, ...errors] },
      });
      assert.deepEqual((await findCrawlRunRecord(opened.runId, db))?.errors, errors);
    } finally {
      await db.crawlRun.deleteMany({ where: { bankId: { in: bankIds } } });
      await db.bank.deleteMany({ where: { id: { in: bankIds } } });
      await db.$disconnect();
    }
  },
);
