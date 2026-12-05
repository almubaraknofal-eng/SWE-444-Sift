/**
 * SFT-73/74/79/80: a finished run against the bank's published cards.
 * Needs a migrated PostgreSQL (CI's throwaway database); skipped without DATABASE_URL.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import { contentHash } from "../src/pending-requests.js";
import {
  approveWithdrawal,
  markCardsVerified,
  findWithdrawalRequest,
  isCollapsed,
  reconcileBankRun,
  rejectWithdrawal,
} from "../src/reconcile.js";

const skip = process.env.DATABASE_URL ? false : "DATABASE_URL not set (needs a migrated database)";

test("the collapse guard: 40% fewer finds than the last successful run is suspect", () => {
  assert.equal(isCollapsed(6, 10), false);
  assert.equal(isCollapsed(5, 10), true);
  assert.equal(isCollapsed(0, null), false, "a first run cannot collapse");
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
  const run = async (pages: Array<{ url: string; html: string | null }>, withOthers = true) => {
    const found = withOthers ? [...pages, ...others] : pages;
    day += 1;
    const now = new Date(Date.UTC(2026, 11, day));
    const row = await db.crawlRun.create({
      data: { bankId: bank.id, trigger: "scheduled", status: "running", startedAt: now },
    });
    const result = await reconcileBankRun(
      {
        bankId: bank.id,
        runId: row.id,
        found: found.map((f) => ({ url: f.url, contentHash: f.html && contentHash(f.html) })),
        now,
      },
      db,
    );
    await db.crawlRun.update({
      where: { id: row.id },
      data: {
        status: result.suspect ? "aborted_guard" : "succeeded",
        finishedAt: now,
        candidatesFound: found.length,
      },
    });
    return { result, now, runId: row.id };
  };
  const card = (id: string) => db.card.findUniqueOrThrow({ where: { id } });
  const goldPage = { url: `${host}/cards/gold?utm_source=x`, html: goldHtml };
  const silverPage = { url: `${host}/cards/silver`, html: "<h1>Silver</h1><p>New fee</p>" };

  try {
    await t.test(
      "an unchanged page refreshes the verification date; a changed one does not",
      async () => {
        const { result, now } = await run([goldPage, silverPage]);
        assert.equal(result.suspect, false);
        assert.equal(result.origin, "first_crawl");
        assert.ok(result.skipKeys.has(`${host}/cards/gold`), "unchanged: not re-extracted");
        assert.ok(!result.skipKeys.has(`${host}/cards/silver`), "changed: extracted for SFT-66");
        assert.equal((await card(gold.id)).verifiedAt?.toISOString(), now.toISOString());
        assert.equal(
          (await card(silver.id)).verifiedAt?.toISOString(),
          "2026-11-01T00:00:00.000Z",
          "silver's page changed: not verified until the change is reviewed",
        );
        if (!result.suspect) assert.deepEqual(result.changed, [silver.id]);
      },
    );

    await t.test(
      "a byte-changed page with the same terms is verified by the semantic check",
      async () => {
        const at = new Date("2026-12-31T00:00:00Z");
        assert.equal(await markCardsVerified([silver.id], at, db), 1);
        assert.equal((await card(silver.id)).verifiedAt?.toISOString(), at.toISOString());
      },
    );

    await t.test("one absence counts but archives nothing; reappearing resets it", async () => {
      const { result } = await run([goldPage]);
      assert.equal(result.origin, "recheck");
      assert.equal((await card(silver.id)).consecutiveAbsences, 1);
      assert.equal((await card(silver.id)).status, "published");
      await run([goldPage, silverPage]);
      assert.equal((await card(silver.id)).consecutiveAbsences, 0);
    });

    await t.test("a collapsed run is suspect: no counts, no refresh", async () => {
      // The last successful run found 10; finding 1 is a collapse.
      const before = await card(gold.id);
      const { result } = await run([goldPage], false);
      assert.equal(result.suspect, true);
      assert.equal((await card(silver.id)).consecutiveAbsences, 0);
      assert.equal((await card(gold.id)).verifiedAt?.getTime(), before.verifiedAt?.getTime());
    });

    let withdrawalId = "";
    await t.test(
      "three absences in a row raise one withdrawal request; nothing is archived",
      async () => {
        const runs = [];
        for (let i = 0; i < 3; i++) runs.push(await run([goldPage]));
        const last = runs[2]?.result;
        assert.ok(last && !last.suspect);
        assert.equal(last.withdrawalRequests.length, 1);
        withdrawalId = last.withdrawalRequests[0] ?? "";
        assert.equal((await card(silver.id)).status, "published");
        const detail = await findWithdrawalRequest(withdrawalId, db);
        assert.deepEqual(
          detail?.runs.map((r) => r.id),
          runs.map((r) => r.runId).reverse(),
          "the three runs that missed it",
        );
        assert.equal(detail?.payload.lastSourceUrl, `${host}/cards/silver`);
        // A fourth absence does not raise a second request.
        const fourth = await run([goldPage]);
        assert.ok(!fourth.result.suspect && fourth.result.withdrawalRequests.length === 0);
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
