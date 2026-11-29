/**
 * Database-backed catalogue checks (SFT-47). They need a real PostgreSQL with the migrations
 * applied, so they run only with SIFT_TEST_DATABASE=1 against a local, disposable database (CI's
 * postgres:16 service). Every write happens inside a transaction that is rolled back.
 *
 *   SIFT_TEST_DATABASE=1 DATABASE_URL=postgresql://…@localhost:…/… pnpm --filter web test
 */
import { describe, expect, it } from "vitest";
import { PrismaClient, type Locale, type Prisma } from "@sift/db";
import {
  assertIsolatedTestDatabase,
  hideOtherPublishedCards,
} from "../../../packages/db/prisma/synthetic-catalogue";
import { referenceCatalogue, type CatalogueResult } from "@/test/catalogue-reference";
import type { SearchParams } from "./filters";

const enabled = process.env.SIFT_TEST_DATABASE === "1";

class Rollback extends Error {}

/** Run `body` in a transaction that always rolls back. */
async function inRollback(body: (tx: Prisma.TransactionClient) => Promise<void>): Promise<void> {
  assertIsolatedTestDatabase();
  const prisma = new PrismaClient();
  try {
    await prisma.$transaction(
      async (tx) => {
        await body(tx);
        throw new Rollback();
      },
      { timeout: 300_000, maxWait: 20_000 },
    );
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  } finally {
    await prisma.$disconnect();
  }
}

type Catalogue = (
  db: Prisma.TransactionClient,
  locale: Locale,
  query: SearchParams,
) => Promise<CatalogueResult>;

/** The implementations under test. */
const implementations: [string, Catalogue][] = [["reference", referenceCatalogue]];

// ─── Search fixture (the cases of search.test.ts, against stored names) ────────────────────

const PREFIX = "sft47_search";
const mark = (...codes: number[]) => String.fromCodePoint(...codes);

/** Six published cards in two banks; names chosen to exercise the search normalisation. */
async function insertSearchFixture(tx: Prisma.TransactionClient): Promise<void> {
  const banks = [
    { id: `${PREFIX}_riyad`, nameEn: "Riyad Bank", nameAr: "بَنْك الرِّيَاض" },
    { id: `${PREFIX}_other`, nameEn: "Other Bank", nameAr: "بنك آخَر".normalize("NFD") },
  ];
  const cards: [id: string, bank: number, en: string, ar: string][] = [
    ["gold", 0, "Gold Card", "البِطَاقَة الذَّهَبِيَّة"],
    ["silver", 0, "Silver", "الفضية"],
    ["platinum", 1, "Platinum", "البلاتينية"],
    // Extended Arabic marks (U+08F0, U+0899) inside a stored name.
    ["marked", 1, "Marked", "ذ" + mark(0x08f0) + "ه" + mark(0x0899) + "بية"],
    // A decomposed accent in a stored Latin name.
    ["cafe", 1, "Café Card".normalize("NFD"), "بطاقة المقهى"],
    // A literal % in a name: the search must treat it as text, not a wildcard.
    ["percent", 1, "100% Back", "مئة بالمئة"],
  ];
  for (const [i, bank] of banks.entries()) {
    await tx.bank.create({
      data: { ...bank, slug: bank.id, homepageUrl: `https://b${i}.search.example/` },
    });
    await tx.bankEntryUrl.create({
      data: { bankId: bank.id, url: `https://b${i}.search.example/cards` },
    });
  }
  for (const [id, bankIndex, en, ar] of cards) {
    const bankId = `${PREFIX}_${bankIndex === 0 ? "riyad" : "other"}`;
    const url = `https://b${bankIndex}.search.example/cards/${id}`;
    await tx.source.create({
      data: {
        id: `${PREFIX}_${id}_src`,
        bankId,
        url,
        sourceType: "html",
        fetchedAt: new Date("2026-10-21T09:00:00Z"),
      },
    });
    await tx.card.create({
      data: {
        id: `${PREFIX}_${id}`,
        bankId,
        sourceId: `${PREFIX}_${id}_src`,
        canonicalUrl: url,
        normalisedName: id,
        rewardType: "cashback",
        status: "published",
        verifiedAt: new Date("2026-10-21T09:00:00Z"),
        translations: {
          create: [
            { locale: "en", name: en },
            { locale: "ar", name: ar },
          ],
        },
      },
    });
  }
  await hideOtherPublishedCards(tx, PREFIX);
}

const ALL = ["cafe", "gold", "marked", "percent", "platinum", "silver"];
const SEARCH_CASES: [query: string, expected: string[]][] = [
  ...["gold", "GoLD", "  old ca  ", "الذهبية", "الذَّهَبِيَّة"].map((q): [string, string[]] => [
    q,
    ["gold"],
  ]),
  // Without the article it also matches the marked name ("ذهبية" once its marks are dropped).
  ["ذَهَبِيَّة", ["gold", "marked"]],
  ...["RIYAD", "riyad bank", "الرياض", "الرِّيَاض", "بنك الرياض"].map((q): [string, string[]] => [
    q,
    ["gold", "silver"],
  ]),
  ["فِضِّيَّة", ["silver"]],
  // Marks in the stored name and in the query are both ignored.
  ["ذهبية", ["gold", "marked"]],
  ["ذ" + mark(0x08f0) + "ه" + mark(0x0899) + "بية", ["gold", "marked"]],
  // A decomposed query and a decomposed stored bank name both match.
  ["آخَر".normalize("NFD"), ["cafe", "marked", "percent", "platinum"]],
  ["café", ["cafe"]],
  ["CAFÉ".normalize("NFD"), ["cafe"]],
  // Literal text: LIKE wildcards and regex syntax match only themselves.
  ["%", ["percent"]],
  ["0% b", ["percent"]],
  ["_", []],
  [".*", []],
  ["missing", []],
  // Blank or marks-only queries are no search at all.
  ["", ALL],
  ["  ", ALL],
  [mark(0x064e, 0x0651), ALL],
];

describe.skipIf(!enabled)("catalogue search against PostgreSQL", () => {
  for (const [name, catalogue] of implementations) {
    it(`${name}: matches stored names in either language, ignoring case and Arabic marks`, async () => {
      await inRollback(async (tx) => {
        await insertSearchFixture(tx);
        for (const locale of ["en", "ar"] as const) {
          for (const [q, expected] of SEARCH_CASES) {
            const result = await catalogue(tx, locale, { q });
            const ids = result.ids.map((id) => id.slice(PREFIX.length + 1)).sort();
            expect(ids, `${locale} ${JSON.stringify(q)}`).toEqual(expected);
            expect(result.total).toBe(expected.length);
          }
        }
      });
    }, 120_000);
  }
});
