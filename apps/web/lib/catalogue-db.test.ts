/**
 * Database-backed catalogue checks (SFT-47). They need a real PostgreSQL with the migrations
 * applied, so they run only with SIFT_TEST_DATABASE=1 against a local, disposable database (CI's
 * postgres:16 service). Every write happens inside a transaction that is rolled back.
 *
 *   SIFT_TEST_DATABASE=1 DATABASE_URL=postgresql://…@localhost:…/… pnpm --filter web test
 */
import { describe, expect, it } from "vitest";
import { PrismaClient, catalogueCardIdsQuery, type Locale, type Prisma } from "@sift/db";
import {
  assertIsolatedTestDatabase,
  hideOtherPublishedCards,
  insertSyntheticCatalogue,
} from "../../../packages/db/prisma/synthetic-catalogue";
import { referenceCatalogue, type CatalogueResult } from "@/test/catalogue-reference";
import { loadCataloguePage } from "./catalogue-page";
import {
  FILTER_REWARD_TYPES,
  parseFilters,
  toCatalogueFilters,
  type SearchParams,
} from "./filters";
import { paginate, parsePage } from "./pagination";
import { normalizeSearch } from "./search";
import { SORT_ORDERS, parseSort } from "./sort";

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

/** The SFT-47 catalogue: search, filters, sort, count and paging in SQL. */
const databaseCatalogue: Catalogue = async (db, locale, query) => {
  const result = await loadCataloguePage(
    locale,
    parseFilters(query),
    parseSort(query),
    parsePage(query),
    db,
  );
  const { catalogue } = result;
  return {
    ids: catalogue.items.map((card) => card.id),
    total: catalogue.total,
    page: catalogue.page,
    pageCount: catalogue.pageCount,
    start: catalogue.start,
    end: catalogue.end,
    unknownFee: result.unknownFeeCount,
    unknownIncome: result.unknownIncomeCount,
    unknownSharia: result.unknownShariaCount,
  };
};

/** The implementations under test: the old in-memory pipeline and the SQL one. */
const implementations: [string, Catalogue][] = [
  ["reference", referenceCatalogue],
  ["database", databaseCatalogue],
];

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

  it("normalises stored names in SQL exactly as normalizeSearch does", async () => {
    // Every combining mark on its own (the Arabic ones must vanish, the rest must stay), plus
    // whole names in both scripts and both cases.
    const marks: string[] = [];
    for (let cp = 0; cp <= 0x10ffff; cp++) {
      if (cp >= 0xd800 && cp <= 0xdfff) continue;
      const ch = String.fromCodePoint(cp);
      if (/\p{Mark}/u.test(ch)) marks.push("a" + ch + "b");
    }
    const names = [
      "Gold Card",
      "ÉMILE BANK",
      "Café".normalize("NFD"),
      "البِطَاقَة الذَّهَبِيَّة",
      "بنك آخَر".normalize("NFD"),
      "ذ" + mark(0x08f0) + "ه" + mark(0x0899) + "بية",
      "ب" + mark(0x0610) + "ن" + mark(0x0670) + "ك" + mark(0x06d6),
    ];
    const samples = [...marks, ...names];
    await inRollback(async (tx) => {
      const rows = await tx.$queryRaw<{ value: string }[]>`
        SELECT public.sift_search_normalize(s) AS value
        FROM unnest(${samples}::text[]) WITH ORDINALITY AS t(s, i) ORDER BY i`;
      const mismatches = samples.filter((s, i) => rows[i]?.value !== normalizeSearch(s));
      expect(mismatches.map((s) => [...s].map((c) => c.codePointAt(0)?.toString(16)))).toEqual([]);
    });
  }, 120_000);
});

// ─── Equivalence on a few hundred synthetic cards ────────────────────────────────────────

const SYNTHETIC = "sft47_synthetic";

/** Filters worth comparing: each filter alone, the awkward searches, and everything at once. */
const FILTER_CASES: SearchParams[] = [
  {},
  { reward: "cashback" },
  { reward: ["points", "miles"] },
  { reward: [...FILTER_REWARD_TYPES] },
  { feeMax: "0" },
  { feeMin: "100", feeMax: "500" },
  { feeMin: "350.5" },
  { income: "10000" },
  { income: "2999" },
  { sharia: "1" },
  { q: "gold" },
  { q: "GOLD 1" },
  { q: "الذهبية" },
  { q: "الذَّهَبِيَّة" },
  { q: "cafe" },
  { q: "café" },
  { q: "alpha" },
  { q: "أَلْفَا" },
  { q: "bank 1" },
  { q: "zzz" },
  { q: "riyad", reward: "cashback", feeMax: "500", income: "20000", sharia: "1" },
  { reward: "miles", feeMin: "0", sharia: "1" },
];

describe.skipIf(!enabled)("database catalogue matches the in-memory reference", () => {
  it("on every filter, sort, locale and page", async () => {
    await inRollback(async (tx) => {
      const synthetic = await insertSyntheticCatalogue(tx, { prefix: SYNTHETIC, cards: 300 });
      expect(synthetic.publishedCardIds.length).toBeGreaterThan(200);
      await hideOtherPublishedCards(tx, SYNTHETIC);

      let compared = 0;
      for (const locale of ["en", "ar"] as const) {
        for (const sort of SORT_ORDERS) {
          for (const filters of FILTER_CASES) {
            // The reference reads and sorts every match once; each page is cut from that list
            // with the same `paginate` the old page used.
            const { all, ...first } = await referenceCatalogue(tx, locale, { ...filters, sort });
            // Every page of the unfiltered list (so the whole order is compared), otherwise the
            // first two pages, one in the middle and a page past the end.
            const pages = Object.keys(filters).length
              ? [1, 2, Math.ceil(first.pageCount / 2), 999]
              : Array.from({ length: first.pageCount }, (_, i) => i + 1).concat(999);
            for (const page of pages) {
              const query = { ...filters, sort, page: String(page) };
              const { items, ...position } = paginate(all, page);
              const expected = { ...first, ...position, ids: items };
              const actual = await databaseCatalogue(tx, locale, query);
              expect(actual, `${locale} ${JSON.stringify(query)}`).toEqual(expected);
              compared++;
            }
          }
        }
      }
      expect(compared).toBeGreaterThan(400);
    });
  }, 600_000);
});

// ─── Index use ───────────────────────────────────────────────────────────────────────────

/** Tables that grow with the catalogue. `bank` (one row per bank) is read directly by design. */
const GROWING_TABLES = new Set(["card", "card_translation", "fee", "reward_tier"]);

interface PlanNode {
  "Node Type": string;
  "Relation Name"?: string;
  "Index Name"?: string;
  Plans?: PlanNode[];
}

function walk(node: PlanNode, visit: (node: PlanNode) => void): void {
  visit(node);
  for (const child of node.Plans ?? []) walk(child, visit);
}

describe.skipIf(!enabled)("catalogue queries use indexes", () => {
  it("every filter and sort can be answered without scanning a growing table", async () => {
    await inRollback(async (tx) => {
      await insertSyntheticCatalogue(tx, { prefix: SYNTHETIC, cards: 300 });
      // With a few hundred rows the planner may rightly prefer a sequential scan. Switching
      // sequential scans off asks a different question: CAN an index serve this? If one cannot,
      // PostgreSQL still falls back to a Seq Scan, and this test catches it.
      await tx.$executeRawUnsafe("SET LOCAL enable_seqscan = off");
      const indexesUsed = new Set<string>();
      for (const locale of ["en", "ar"] as const) {
        for (const sort of SORT_ORDERS) {
          for (const query of FILTER_CASES) {
            const sql = catalogueCardIdsQuery(
              locale,
              toCatalogueFilters(parseFilters(query)),
              sort,
              {
                offset: 0,
                limit: 6,
              },
            );
            const [row] = await tx.$queryRaw<{ "QUERY PLAN": [{ Plan: PlanNode }] }[]>`
              EXPLAIN (FORMAT JSON) ${sql}`;
            const plan = row?.["QUERY PLAN"][0]?.Plan;
            expect(plan).toBeDefined();
            walk(plan as PlanNode, (node) => {
              const label = `${locale} ${sort} ${JSON.stringify(query)}`;
              if (node["Node Type"] === "Seq Scan") {
                expect(GROWING_TABLES.has(node["Relation Name"] ?? ""), label).toBe(false);
              }
              if (node["Index Name"]) indexesUsed.add(node["Index Name"]);
            });
          }
        }
      }
      // Which indexes the planner picks depends on the data and the PostgreSQL version; that it
      // never needs a sequential scan of a growing table is what matters.
      expect(indexesUsed.size).toBeGreaterThan(0);

      // At this size the planner checks each card's own names through (card_id, locale). As the
      // table grows it can switch to the trigram index instead, which needs the index to match
      // the search expression exactly. Check that it does.
      const [search] = await tx.$queryRaw<{ "QUERY PLAN": [{ Plan: PlanNode }] }[]>`
        EXPLAIN (FORMAT JSON) SELECT card_id FROM card_translation
        WHERE public.sift_search_normalize(name) LIKE ${"%gold%"}`;
      const searchIndexes: string[] = [];
      walk(search?.["QUERY PLAN"][0]?.Plan as PlanNode, (node) => {
        if (node["Index Name"]) searchIndexes.push(node["Index Name"]);
      });
      expect(searchIndexes).toContain("card_translation_name_search_idx");
    });
  }, 300_000);
});
