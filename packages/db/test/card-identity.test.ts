import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import { confirmCardUrlMatch } from "../src/card-identity.js";
import { finishCrawlRun } from "../src/crawl-runs.js";
import { findDiscoveryCandidates, saveDiscoveryCandidates } from "../src/discovery.js";

test(
  "discovery preserves card identity across runs and requires confirmation for moves",
  {
    skip: process.env.DATABASE_URL ? false : "Needs a migrated PostgreSQL database",
  },
  async () => {
    const db = new PrismaClient();
    const bank = `identity_${randomUUID()}`;
    const other = `${bank}_other`;
    const reviewer = `${bank}_admin`;
    const origin = "https://bank.example";
    const previous = `${origin}/cards/gold?utm_source=old`;
    const proposed = `${origin}/cards/new-gold`;
    const candidate = (url: string, cardName?: string) => ({
      stage: "sitemap" as const,
      decision: "candidate" as const,
      reason: "Card URL",
      foundOn: `${origin}/sitemap.xml`,
      url,
      cardName,
    });
    async function crawl(bankId: string, ...records: ReturnType<typeof candidate>[]) {
      const run = await db.crawlRun.create({ data: { bankId, trigger: "manual" } });
      await saveDiscoveryCandidates(run.id, records, db);
      await finishCrawlRun(
        run.id,
        {
          status: "succeeded",
          pagesFetched: records.length,
          candidatesFound: records.length,
          cardsFound: records.length,
          requestsCreated: 0,
          errors: [],
        },
        db,
      );
      return findDiscoveryCandidates(run.id, {}, db);
    }

    try {
      for (const id of [bank, other]) {
        await db.bank.create({
          data: {
            id,
            slug: id,
            nameAr: "بنك",
            nameEn: "Bank",
            homepageUrl: origin,
            entryUrls: { create: { url: origin } },
          },
        });
      }
      await db.user.create({
        data: { id: reviewer, email: `${reviewer}@example.test`, role: "admin" },
      });
      const source = await db.source.create({
        data: { bankId: bank, url: previous, sourceType: "html", fetchedAt: new Date() },
      });
      const card = await db.card.create({
        data: {
          bankId: bank,
          sourceId: source.id,
          canonicalUrl: previous,
          normalisedName: "gold card",
          status: "published",
          verifiedAt: source.fetchedAt,
          rewardType: "cashback",
        },
      });
      const another = await db.card.create({
        data: {
          bankId: bank,
          sourceId: source.id,
          canonicalUrl: `${origin}/cards/another-gold`,
          normalisedName: "gold card",
          status: "published",
          verifiedAt: source.fetchedAt,
          rewardType: "points",
        },
      });
      const foreign = await db.source.create({
        data: { bankId: other, url: proposed, sourceType: "html", fetchedAt: new Date() },
      });
      const otherCard = await db.card.create({
        data: {
          bankId: other,
          sourceId: foreign.id,
          canonicalUrl: proposed,
          normalisedName: "gold card",
          status: "published",
          verifiedAt: foreign.fetchedAt,
          rewardType: "cashback",
        },
      });

      const [exact] = await crawl(bank, candidate(`${origin}/cards/gold#rates`, "Different name"));
      assert.equal(exact?.identity, "potential_change");
      assert.equal(exact?.matchedCardId, card.id);
      const [crossBank] = await crawl(other, candidate(previous));
      assert.equal(crossBank?.identity, "new_card");
      const [similar] = await crawl(bank, candidate(`${origin}/cards/gold-plus`, "Gold Card Plus"));
      assert.equal(similar?.identity, "new_card");

      const [possible] = await crawl(
        bank,
        candidate(`${proposed}?utm_source=sitemap`, " ＧＯＬＤ  Card "),
      );
      assert.equal(possible?.identity, "possible_match");
      assert.equal(possible?.matchedCardId, null);
      await crawl(bank, candidate(proposed, "Gold Card"));
      const proposals = await db.cardUrlMatch.findMany({
        where: { card: { bankId: bank }, proposedUrl: proposed },
      });
      assert.deepEqual(
        new Set(proposals.map((match) => match.cardId)),
        new Set([card.id, another.id]),
      );
      assert.equal(proposals.length, 2);
      assert.equal(
        (await db.card.findUniqueOrThrow({ where: { id: card.id } })).canonicalUrl,
        previous,
      );

      const selected = proposals.find((match) => match.cardId === card.id);
      const competing = proposals.find((match) => match.cardId === another.id);
      assert.ok(selected && competing);
      assert.equal(await confirmCardUrlMatch(selected.id, reviewer, db), true);
      assert.equal(await confirmCardUrlMatch(selected.id, reviewer, db), true);
      assert.equal(await confirmCardUrlMatch(competing.id, reviewer, db), false);
      const updated = await db.card.findUniqueOrThrow({ where: { id: card.id } });
      assert.equal(updated.canonicalUrl, proposed);
      assert.equal(updated.sourceId, source.id);
      assert.equal(updated.bankId, bank);
      assert.equal(updated.status, "published");
      assert.deepEqual(updated.verifiedAt, card.verifiedAt);
      assert.equal(
        (await db.card.findUniqueOrThrow({ where: { id: another.id } })).canonicalUrl,
        another.canonicalUrl,
      );
      assert.equal(
        (await db.card.findUniqueOrThrow({ where: { id: otherCard.id } })).canonicalUrl,
        proposed,
      );
      assert.equal(
        (await db.cardUrlMatch.findUniqueOrThrow({ where: { id: selected.id } })).confirmedById,
        reviewer,
      );
      const [seenAgain] = await crawl(bank, candidate(proposed));
      assert.equal(seenAgain?.matchedCardId, card.id);
      assert.equal(seenAgain?.identity, "potential_change");

      const staleUrl = `${origin}/cards/moved-again`;
      await crawl(bank, candidate(staleUrl, "Gold Card"));
      const stale = await db.cardUrlMatch.findFirstOrThrow({
        where: { cardId: card.id, proposedUrl: staleUrl },
      });
      await db.card.update({
        where: { id: card.id },
        data: {
          normalisedName: "gold card renamed",
          updatedAt: new Date(updated.updatedAt.getTime() + 1000),
        },
      });
      assert.equal(await confirmCardUrlMatch(stale.id, reviewer, db), false);
    } finally {
      const bankId = { in: [bank, other] };
      await db.$transaction(async (tx) => {
        await tx.crawlRun.deleteMany({ where: { bankId } });
        await tx.card.deleteMany({ where: { bankId } });
        await tx.source.deleteMany({ where: { bankId } });
        await tx.bankEntryUrl.deleteMany({ where: { bankId } });
        await tx.bank.deleteMany({ where: { id: bankId } });
        await tx.user.deleteMany({ where: { id: reviewer } });
      });
      await db.$disconnect();
    }
  },
);
