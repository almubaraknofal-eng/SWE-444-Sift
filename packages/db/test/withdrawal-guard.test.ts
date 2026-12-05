import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import { finishCrawlRun, startCrawlRun } from "../src/crawl-runs.js";
import { completeCrawlWithWithdrawalGuard, type CrawlPresence } from "../src/withdrawal-guard.js";

test(
  "scheduled crawl finalization protects the published catalogue",
  {
    skip: process.env.DATABASE_URL ? false : "Needs a migrated PostgreSQL database",
  },
  async (t) => {
    const db = new PrismaClient();
    const bankIds: string[] = [];
    const prefix = `guard-${randomUUID()}`;
    const host = "https://bank.example";
    const gold = `${host}/cards/gold`;
    const otherUrls = ["silver", "platinum", "travel", "cashback"].map(
      (name) => `${host}/cards/${name}`,
    );
    const publishedAt = new Date("2026-10-01T08:00:00Z");
    let hour = 0;
    const clock = () => new Date(Date.UTC(2026, 11, 5, hour++));
    const stats = (foundUrls: readonly string[]) => ({
      pagesFetched: 10,
      candidatesFound: foundUrls.length,
      cardsFound: foundUrls.length,
      requestsCreated: 0,
      errors: [],
      now: clock(),
    });
    async function bank(suffix: string) {
      const row = await db.bank.create({
        data: {
          slug: `${prefix}-${suffix}`,
          nameAr: "بنك",
          nameEn: suffix,
          homepageUrl: host,
          entryUrls: { create: { url: host } },
        },
      });
      bankIds.push(row.id);
      return row.id;
    }
    async function card(bankId: string, canonicalUrl: string, consecutiveAbsences = 0) {
      const source = await db.source.create({
        data: { bankId, url: canonicalUrl, sourceType: "html", fetchedAt: publishedAt },
      });
      return db.card.create({
        data: {
          bankId,
          sourceId: source.id,
          canonicalUrl,
          normalisedName: "Gold Card",
          status: "published",
          rewardType: "cashback",
          publishedAt,
          verifiedAt: publishedAt,
          lastSeenAt: publishedAt,
          consecutiveAbsences,
        },
      });
    }
    async function open(bankId: string) {
      const run = await startCrawlRun(bankId, "scheduled", { now: clock() }, db);
      assert.ok(run.started);
      return run.runId;
    }
    async function assess(
      bankId: string,
      foundUrls: string[],
      evidence: Partial<CrawlPresence> = {},
      concurrent = false,
    ) {
      const id = await open(bankId);
      const result = stats(foundUrls);
      const presence = {
        foundUrls,
        uncertainUrls: [],
        coversUrl: (url: string) => url.startsWith(`${host}/`),
        ...evidence,
      };
      const retry = () => completeCrawlWithWithdrawalGuard(id, result, presence, db);
      const outcome = retry();
      if (concurrent) {
        const [first, repeated] = await Promise.all([outcome, retry()]);
        assert.deepEqual(repeated, first);
      }
      return { id, outcome: await outcome, retry };
    }
    const storedCard = (id: string) => db.card.findUniqueOrThrow({ where: { id } });
    const withdrawals = (id: string) =>
      db.pendingRequest.findMany({ where: { cardId: id, kind: "withdrawal" } });

    try {
      const firstBank = await bank("first");
      const secondBank = await bank("second");
      const missing = await card(firstBank, `${gold}?utm_source=legacy`);
      const [silver] = otherUrls;
      assert.ok(silver);
      const similarlyNamed = await card(firstBank, silver, 1);
      const foreign = await card(secondBank, gold, 2);
      const assertCounter = async (expected: number) => {
        const row = await storedCard(missing.id);
        assert.equal(row.consecutiveAbsences, expected);
        assert.equal(row.status, "published");
        assert.equal(row.archivedAt, null);
        assert.deepEqual(row.verifiedAt, publishedAt);
      };
      await t.test(
        "the first trustworthy run and a zero baseline cannot prove absence",
        async () => {
          const first = await assess(firstBank, [...otherUrls, `${host}/cards/extra`]);
          assert.equal(first.outcome.status, "succeeded");
          await assertCounter(0);
          const baseline = await open(secondBank);
          await finishCrawlRun(baseline, { ...stats([]), status: "succeeded" }, db);
          assert.equal((await assess(secondBank, otherUrls)).outcome.status, "succeeded");
          assert.equal((await storedCard(foreign.id)).consecutiveAbsences, 2);
        },
      );
      await t.test(
        "a drop of exactly 40 percent is suspect and cannot become a baseline",
        async () => {
          const exactly40 = await assess(firstBank, otherUrls.slice(0, 3));
          assert.equal(exactly40.outcome.status, "aborted_guard");
          const saved = await db.crawlRun.findUniqueOrThrow({ where: { id: exactly40.id } });
          assert.equal(saved.status, "aborted_guard");
          assert.match(saved.error ?? "", /3 cards, down from 5.*40%/);
          assert.equal(
            (await assess(firstBank, otherUrls.slice(0, 2))).outcome.status,
            "aborted_guard",
          );
          await assertCounter(0);
        },
      );
      await t.test(
        "valid absences count once, and only the third queues a withdrawal",
        async () => {
          const first = await assess(firstBank, otherUrls);
          assert.equal(first.outcome.status, "succeeded");
          assert.deepEqual(await first.retry(), first.outcome);
          await assertCounter(1);
          assert.equal((await withdrawals(missing.id)).length, 0);
          const failed = await open(firstBank);
          await finishCrawlRun(
            failed,
            {
              ...stats(otherUrls),
              cardsFound: 99,
              status: "failed",
              error: "Test failure",
            },
            db,
          );
          assert.equal(
            (
              await completeCrawlWithWithdrawalGuard(
                failed,
                stats(otherUrls),
                {
                  foundUrls: otherUrls,
                  uncertainUrls: [],
                  coversUrl: () => true,
                },
                db,
              )
            ).status,
            "failed",
          );
          assert.equal(
            (await assess(firstBank, otherUrls, { incompleteReason: "Page cap reached" })).outcome
              .status,
            "aborted_guard",
          );
          await assertCounter(1);
          await assess(firstBank, otherUrls);
          await assertCounter(2);
          assert.equal((await withdrawals(missing.id)).length, 0);
          const third = await assess(firstBank, otherUrls, {}, true);
          assert.deepEqual(third.outcome, { status: "succeeded", requestsCreated: 1 });
          assert.deepEqual(await third.retry(), third.outcome);
          await assertCounter(3);
          const [request, extra] = await withdrawals(missing.id);
          assert.ok(request && !extra);
          assert.equal(request.status, "pending");
          assert.equal(request.crawlRunId, third.id);
          assert.equal(request.sourceId, missing.sourceId);
          assert.equal(
            (await db.crawlRun.findUniqueOrThrow({ where: { id: third.id } })).requestsCreated,
            1,
          );
          await assess(firstBank, otherUrls);
          assert.equal((await withdrawals(missing.id)).length, 1);
          assert.equal((await storedCard(foreign.id)).consecutiveAbsences, 2);
        },
      );
      await t.test(
        "exact canonical sightings reset the right card and protect unclear URLs",
        async () => {
          const returning = await assess(firstBank, [`${gold}#rates`, ...otherUrls.slice(1)]);
          assert.equal(returning.outcome.status, "succeeded");
          await assertCounter(0);
          assert.equal((await storedCard(similarlyNamed.id)).consecutiveAbsences, 1);
          const { lastSeenAt } = await storedCard(missing.id);
          assert.ok(lastSeenAt && lastSeenAt > publishedAt);
          await assess(firstBank, otherUrls, { uncertainUrls: [gold] });
          await assess(firstBank, otherUrls, { coversUrl: (url) => url !== gold });
          await assertCounter(0);
          for (let i = 0; i < 3; i++) await assess(firstBank, otherUrls);
          assert.equal((await withdrawals(missing.id)).length, 1);
          await assertCounter(3);
        },
      );
    } finally {
      const bankId = { in: bankIds };
      await db.pendingRequest.deleteMany({ where: { bankId } });
      await db.crawlRun.deleteMany({ where: { bankId } });
      await db.card.deleteMany({ where: { bankId } });
      await db.source.deleteMany({ where: { bankId } });
      await db.bank.deleteMany({ where: { id: bankId } });
      await db.$disconnect();
    }
  },
);
