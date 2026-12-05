/**
 * SFT-73/74/79/80: a finished run against the bank's published cards.
 * Needs a migrated PostgreSQL (CI's throwaway database); skipped without DATABASE_URL.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import { contentHash } from "../src/pending-requests.js";
import { finishCrawlRun } from "../src/crawl-runs.js";
import {
  approveWithdrawal,
  findWithdrawalRequest,
  isCollapsed,
  planBankRun,
  reconcileBankRun,
  rejectWithdrawal,
} from "../src/reconcile.js";

const skip = process.env.DATABASE_URL ? false : "DATABASE_URL not set (needs a migrated database)";

test("the collapse guard: 40% fewer finds than the last successful run is suspect", () => {
  assert.equal(isCollapsed(60, 100), true);
  assert.equal(isCollapsed(61, 100), false);
  assert.equal(isCollapsed(6, 10), true);
  assert.equal(isCollapsed(5, 10), true);
  assert.equal(isCollapsed(0, null), false, "a first run cannot collapse");
  assert.equal(isCollapsed(0, 0), false, "a zero baseline cannot collapse");
});

test("reconciling runs with published cards", { skip }, async (t) => {
  const db = new PrismaClient();
  const tag = randomUUID().slice(0, 8);
  const host = `https://recon-${tag}.example`;
  const bank = await db.bank.create({
    data: {
      slug: `recon-${tag}`,
      nameAr: "بنك",
      nameEn: `Recon ${tag}`,
      homepageUrl: `${host}/`,
      entryUrls: { create: { url: `${host}/` } },
    },
  });
  const admin = await db.user.create({
    data: { email: `recon-${tag}@example.com`, role: "admin", passwordHash: "x" },
  });
  const goldHtml = "<h1>Gold</h1><p>Annual fee SAR 350</p>";
  const published = async (slug: string, html: string | null) => {
    const source = await db.source.create({
      data: {
        bankId: bank.id,
        url: `${host}/cards/${slug}`,
        sourceType: "html",
        fetchedAt: new Date("2026-11-01T00:00:00Z"),
        contentHash: html === null ? null : contentHash(html),
      },
    });
    return db.card.create({
      data: {
        bankId: bank.id,
        sourceId: source.id,
        canonicalUrl: `${host}/cards/${slug}`,
        normalisedName: `${slug} ${tag}`,
        rewardType: "cashback",
        status: "published",
        publishedAt: new Date("2026-11-01T00:00:00Z"),
        verifiedAt: new Date("2026-11-01T00:00:00Z"),
        translations: {
          create: [
            { locale: "en", name: `${slug} ${tag}` },
            { locale: "ar", name: `بطاقة ${slug}` },
          ],
        },
      },
    });
  };
  const gold = await published("gold", goldHtml);
  const silver = await published("silver", "<h1>Silver</h1>");
  let day = 0;
  /** One run: open, reconcile, close as succeeded unless suspect. */
  // Eight other card pages the bank lists, so one missing card is a small drop, not a collapse.
  const others = Array.from({ length: 8 }, (_, i) => ({
    url: `${host}/cards/other-${i}`,
    html: `<p>other ${i}</p>`,
  }));
  const openRun = async (pages: Array<{ url: string; html: string | null }>, withOthers = true) => {
    const found = withOthers ? [...pages, ...others] : pages;
    day += 1;
    const now = new Date(Date.UTC(2026, 11, day));
    const row = await db.crawlRun.create({
      data: { bankId: bank.id, trigger: "scheduled", status: "running", startedAt: now },
    });
    return {
      bankId: bank.id,
      runId: row.id,
      found: found.map((f) => ({ url: f.url, contentHash: f.html && contentHash(f.html) })),
      stats: {
        now,
        pagesFetched: found.length,
        cardsFound: found.length,
        candidatesFound: found.length,
        requestsCreated: 0,
        errors: [],
      },
      unchangedCardIds: [] as string[],
    };
  };
  const run = async (pages: Array<{ url: string; html: string | null }>, withOthers = true) => {
    const input = await openRun(pages, withOthers);
    const plan = await planBankRun(input, db);
    const result = await reconcileBankRun(input, db);
    return { result, plan, now: input.stats.now, runId: input.runId };
  };
  const card = (id: string) => db.card.findUniqueOrThrow({ where: { id } });
  const goldPage = { url: `${host}/cards/gold?utm_source=x`, html: goldHtml };
  const silverPage = { url: `${host}/cards/silver`, html: "<h1>Silver</h1><p>New fee</p>" };

  try {
    await t.test("an empty first run is suspect and supplies no baseline", async () => {
      const input = await openRun([], false);
      const result = await reconcileBankRun(input, db);
      assert.equal(result.status, "aborted_guard");
      assert.match(result.error ?? "", /no card pages/);
      assert.equal((await card(silver.id)).consecutiveAbsences, 0);
    });
    await t.test(
      "an unchanged page refreshes the verification date; a changed one does not",
      async () => {
        const { result, plan, now } = await run([goldPage]);
        assert.equal(result.status, "succeeded");
        assert.equal(plan.origin, "first_crawl");
        assert.ok(plan.skipKeys.has(`${host}/cards/gold`), "unchanged: not re-extracted");
        assert.ok(!plan.skipKeys.has(`${host}/cards/silver`), "changed: extracted for SFT-66");
        assert.equal((await card(gold.id)).verifiedAt?.toISOString(), now.toISOString());
        assert.equal(
          (await card(silver.id)).consecutiveAbsences,
          0,
          "the first positive run sets a baseline",
        );
        assert.equal(
          (await card(silver.id)).verifiedAt?.toISOString(),
          "2026-11-01T00:00:00.000Z",
          "silver's page changed: not verified until the change is reviewed",
        );
      },
    );

    await t.test(
      "a byte-changed page with the same terms is verified by the semantic check",
      async () => {
        const input = await openRun([goldPage, silverPage]);
        input.unchangedCardIds.push(silver.id);
        const at = input.stats.now;
        assert.equal((await reconcileBankRun(input, db)).status, "succeeded");
        assert.equal((await card(silver.id)).verifiedAt?.toISOString(), at.toISOString());
      },
    );

    await t.test("one absence counts but archives nothing; reappearing resets it", async () => {
      const { plan } = await run([goldPage]);
      assert.equal(plan.origin, "recheck");
      assert.equal((await card(silver.id)).consecutiveAbsences, 1);
      assert.equal((await card(silver.id)).status, "published");
      await run([goldPage, silverPage]);
      assert.equal((await card(silver.id)).consecutiveAbsences, 0);
    });

    await t.test("a collapsed run is suspect: no counts, no refresh", async () => {
      // The last successful run found 10; finding 6 hits the inclusive threshold.
      const before = await card(gold.id);
      const { result, runId } = await run([goldPage, ...others.slice(0, 5)], false);
      assert.equal(result.status, "aborted_guard");
      assert.equal(
        (await db.crawlRun.findUniqueOrThrow({ where: { id: runId } })).status,
        "aborted_guard",
      );
      assert.equal((await card(silver.id)).consecutiveAbsences, 0);
      assert.equal((await card(gold.id)).verifiedAt?.getTime(), before.verifiedAt?.getTime());
    });

    await t.test(
      "a 10% drop with incomplete coverage cannot trigger the third absence",
      async () => {
        await db.card.update({ where: { id: silver.id }, data: { consecutiveAbsences: 2 } });
        const before = await card(gold.id);
        const input = await openRun([goldPage]);
        assert.equal(input.found.length, 9);
        assert.equal(isCollapsed(input.found.length, 10), false);
        input.unchangedCardIds.push(gold.id);
        const result = await reconcileBankRun(
          { ...input, coverageIssue: "crawl reached its page cap" },
          db,
        );
        assert.equal(result.status, "aborted_guard");
        assert.match(result.error ?? "", /page cap/);
        assert.equal(
          (await db.crawlRun.findUniqueOrThrow({ where: { id: input.runId } })).status,
          "aborted_guard",
        );
        assert.deepEqual(
          await reconcileBankRun(input, db),
          result,
          "a retry cannot override lost coverage",
        );
        assert.equal((await card(silver.id)).consecutiveAbsences, 2);
        assert.equal(await db.pendingRequest.count({ where: { crawlRunId: input.runId } }), 0);
        assert.deepEqual((await card(gold.id)).verifiedAt, before.verifiedAt);
        assert.deepEqual((await card(gold.id)).lastSeenAt, before.lastSeenAt);
        await db.card.update({ where: { id: silver.id }, data: { consecutiveAbsences: 0 } });
      },
    );

    await t.test(
      "a failed finalization rolls back a third absence, withdrawal and verification",
      async () => {
        await db.card.update({ where: { id: silver.id }, data: { consecutiveAbsences: 2 } });
        const before = await card(gold.id);
        const input = await openRun([goldPage]);
        await planBankRun(input, db);
        assert.equal((await card(silver.id)).consecutiveAbsences, 2);
        await assert.rejects(
          reconcileBankRun(
            {
              ...input,
              stats: { ...input.stats, pagesFetched: -1 },
            },
            db,
          ),
        );
        assert.equal((await card(silver.id)).consecutiveAbsences, 2);
        assert.equal(await db.pendingRequest.count({ where: { crawlRunId: input.runId } }), 0);
        assert.deepEqual((await card(gold.id)).verifiedAt, before.verifiedAt);
        assert.equal(
          (await db.crawlRun.findUniqueOrThrow({ where: { id: input.runId } })).status,
          "running",
        );
        await finishCrawlRun(
          input.runId,
          { ...input.stats, status: "failed", error: "Test finalization error" },
          db,
        );
        assert.equal((await reconcileBankRun(input, db)).status, "failed");
        assert.equal((await card(silver.id)).consecutiveAbsences, 2);
        await db.card.update({ where: { id: silver.id }, data: { consecutiveAbsences: 0 } });
      },
    );

    let withdrawalId = "";
    await t.test(
      "three absences in a row raise one withdrawal request; nothing is archived",
      async () => {
        const runs = [];
        for (let i = 0; i < 2; i++) runs.push(await run([goldPage]));
        const third = await openRun([goldPage]);
        const [last, duplicate] = await Promise.all([
          reconcileBankRun(third, db),
          reconcileBankRun(third, db),
        ]);
        for (const closed of [last, duplicate]) {
          assert.equal(closed.status, "succeeded");
          assert.equal(closed.requestsCreated, 1);
        }
        assert.equal((last.observations ?? duplicate.observations)?.withdrawalRequests, 1);
        assert.ok(!last.observations || !duplicate.observations);
        assert.equal((await card(silver.id)).consecutiveAbsences, 3);
        const requests = await db.pendingRequest.findMany({
          where: { crawlRunId: third.runId, kind: "withdrawal" },
        });
        assert.equal(requests.length, 1);
        withdrawalId = requests[0]?.id ?? "";
        assert.equal((await card(silver.id)).status, "published");
        const detail = await findWithdrawalRequest(withdrawalId, db);
        assert.deepEqual(
          detail?.runs.map((r) => r.id),
          [third.runId, ...runs.map((r) => r.runId).reverse()],
          "the three runs that missed it",
        );
        assert.equal(detail?.payload.lastSourceUrl, `${host}/cards/silver`);
        assert.equal(detail?.payload.consecutiveAbsences, 3);
        assert.ok(detail?.payload.lastSeenAt);
        // A fourth absence does not raise a second request.
        const fourth = await run([goldPage]);
        assert.equal(fourth.result.requestsCreated, 0);
      },
    );

    await t.test(
      "rejecting keeps the card published, resets the count, does not refresh",
      async () => {
        const before = await card(silver.id);
        assert.equal(
          await rejectWithdrawal(withdrawalId, { userId: admin.id, reason: " " }, db),
          false,
        );
        assert.ok(
          await rejectWithdrawal(withdrawalId, { userId: admin.id, reason: "Page moved" }, db),
        );
        const after = await card(silver.id);
        assert.equal(after.status, "published");
        assert.equal(after.consecutiveAbsences, 0);
        assert.equal(after.verifiedAt?.getTime(), before.verifiedAt?.getTime());
      },
    );

    await t.test("approving a withdrawal archives the card", async () => {
      for (let i = 0; i < 3; i++) await run([goldPage]);
      const open = await db.pendingRequest.findFirstOrThrow({
        where: { cardId: silver.id, kind: "withdrawal", status: "pending" },
      });
      assert.ok(await approveWithdrawal(open.id, { userId: admin.id }, db));
      const after = await card(silver.id);
      assert.equal(after.status, "archived");
      assert.ok(after.archivedAt);
      assert.equal(await approveWithdrawal(open.id, { userId: admin.id }, db), false);
    });

    await t.test("a historical zero baseline cannot support an absence", async () => {
      const legacy = await openRun([], false);
      await finishCrawlRun(legacy.runId, { ...legacy.stats, status: "succeeded" }, db);
      const before = await card(gold.id);
      const { result } = await run([]);
      assert.equal(result.status, "succeeded");
      assert.equal((await card(gold.id)).consecutiveAbsences, before.consecutiveAbsences);
    });
  } finally {
    await db.pendingRequest.deleteMany({ where: { bankId: bank.id } });
    await db.cardTranslation.deleteMany({ where: { card: { bankId: bank.id } } });
    await db.card.deleteMany({ where: { bankId: bank.id } });
    await db.source.deleteMany({ where: { bankId: bank.id } });
    await db.crawlRun.deleteMany({ where: { bankId: bank.id } });
    await db.bank.delete({ where: { id: bank.id } });
    await db.user.delete({ where: { id: admin.id } });
    await db.$disconnect();
  }
});
