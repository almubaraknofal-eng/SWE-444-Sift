/**
 * The catalogue pipeline as it worked before SFT-47, kept as the reference the database-side
 * catalogue must agree with (lib/catalogue-db.test.ts). It loads every published card's names to
 * search them, loads every matching card, then sorts and pages in JavaScript: correct, but it
 * reads the whole catalogue on every request. Test-only; never imported by the app.
 *
 * The Prisma `where` builders below are the pre-SFT-47 lib/filters.ts and lib/search.ts code,
 * moved here unchanged; filters.test.ts and search.test.ts still pin their meaning.
 */
import type { Locale, Prisma } from "@sift/db";
import { toCardList } from "@/lib/catalogue";
import {
  hasFeeFilter,
  hasIncomeFilter,
  hasShariaFilter,
  parseFilters,
  type CatalogueFilters,
  type SearchParams,
} from "@/lib/filters";
import { paginate, parsePage } from "@/lib/pagination";
import { normalizeSearch } from "@/lib/search";
import { parseSort } from "@/lib/sort";

// ─── Search (was lib/search.ts) ─────────────────────────────────────────────────────────────

export interface SearchableCard {
  id: string;
  bank: { nameAr: string; nameEn: string };
  translations: { name: string }[];
}

/** Match either language, independently of the display locale. Names come from published cards. */
export function buildSearchWhere(cards: SearchableCard[], query: string): Prisma.CardWhereInput {
  const needle = normalizeSearch(query);
  if (!needle) return {};
  const ids = cards
    .filter((card) =>
      [card.bank.nameAr, card.bank.nameEn, ...card.translations.map(({ name }) => name)].some(
        (name) => normalizeSearch(name).includes(needle),
      ),
    )
    .map(({ id }) => id);
  return { id: { in: ids } };
}

// ─── Filters (was lib/filters.ts) ───────────────────────────────────────────────────────────

/** Which filter a condition comes from, so one can be left out (see the build*UnknownWhere). */
type FilterName = "reward" | "fee" | "income" | "sharia";

function conditionsFor(
  filters: CatalogueFilters,
  searchWhere: Prisma.CardWhereInput,
  omit?: FilterName,
): Prisma.CardWhereInput[] {
  const and: Prisma.CardWhereInput[] = [];
  if (Object.keys(searchWhere).length > 0) and.push(searchWhere);

  // Reward types are a union: a card matches if its main reward type, or the type of any of its
  // reward tiers, is one of the selected types. So a card offering cashback and points appears
  // under Cashback and under Points.
  if (omit !== "reward" && filters.rewardTypes.length > 0) {
    const types = filters.rewardTypes;
    and.push({
      OR: [{ rewardType: { in: types } }, { rewardTiers: { some: { rewardType: { in: types } } } }],
    });
  }

  // Annual fee inside the range, bounds included. A card whose fee is not published (no fee row,
  // or a NULL annual fee) never satisfies a comparison in SQL, so it is left out, never read as 0.
  if (omit !== "fee" && hasFeeFilter(filters)) {
    const annualFee: Prisma.DecimalNullableFilter = {};
    if (filters.feeMin !== null) annualFee.gte = filters.feeMin;
    if (filters.feeMax !== null) annualFee.lte = filters.feeMax;
    and.push({ fee: { is: { annualFee } } });
  }

  // Published minimum monthly income at or below the visitor's income. A card whose minimum the
  // bank has not published (NULL) fails the comparison in SQL, so it is left out rather than
  // assumed to qualify.
  if (omit !== "income" && filters.income !== null) {
    and.push({ minMonthlyIncome: { lte: filters.income } });
  }

  // Only cards the bank publishes as Sharia-compliant (`true`). A card the bank says is not
  // compliant (`false`) is left out, and so is one where the bank does not say (NULL): it is
  // never guessed to be compliant.
  if (omit !== "sharia" && hasShariaFilter(filters)) {
    and.push({ shariaCompliant: true });
  }

  return and;
}

function toWhere(and: Prisma.CardWhereInput[]): Prisma.CardWhereInput {
  return and.length > 0 ? { AND: and } : {};
}

/** The database condition for the filters (combined with `status = published` by the query). */
export function buildCardWhere(
  filters: CatalogueFilters,
  searchWhere: Prisma.CardWhereInput = {},
): Prisma.CardWhereInput {
  return toWhere(conditionsFor(filters, searchWhere));
}

/**
 * Cards the fee filter hides only because the bank has not published an annual fee: they match
 * every other active filter, but have no fee row or a NULL annual fee. `null` when no fee filter
 * is active.
 */
export function buildUnknownFeeWhere(
  filters: CatalogueFilters,
  searchWhere: Prisma.CardWhereInput = {},
): Prisma.CardWhereInput | null {
  if (!hasFeeFilter(filters)) return null;
  return toWhere([
    ...conditionsFor(filters, searchWhere, "fee"),
    { OR: [{ fee: { is: null } }, { fee: { is: { annualFee: null } } }] },
  ]);
}

/**
 * Cards the income filter hides only because the bank has not published a minimum income. `null`
 * when no income is set.
 */
export function buildUnknownIncomeWhere(
  filters: CatalogueFilters,
  searchWhere: Prisma.CardWhereInput = {},
): Prisma.CardWhereInput | null {
  if (!hasIncomeFilter(filters)) return null;
  return toWhere([...conditionsFor(filters, searchWhere, "income"), { minMonthlyIncome: null }]);
}

/**
 * Cards the Sharia filter hides only because the bank does not state whether they are
 * Sharia-compliant (NULL). Cards the bank says are not compliant (`false`) are not counted.
 * `null` when the Sharia filter is off.
 */
export function buildUnknownShariaWhere(
  filters: CatalogueFilters,
  searchWhere: Prisma.CardWhereInput = {},
): Prisma.CardWhereInput | null {
  if (!hasShariaFilter(filters)) return null;
  return toWhere([...conditionsFor(filters, searchWhere, "sharia"), { shariaCompliant: null }]);
}

// ─── The whole pipeline (was app/[locale]/page.tsx) ─────────────────────────────────────────

/** What the catalogue page shows for one request, independent of how it was computed. */
export interface CatalogueResult {
  ids: string[];
  total: number;
  page: number;
  pageCount: number;
  start: number;
  end: number;
  unknownFee: number;
  unknownIncome: number;
  unknownSharia: number;
}

const published = (where: Prisma.CardWhereInput): Prisma.CardWhereInput => ({
  AND: [{ status: "published" }, where],
});

/** The reference result, plus every matching card id in order (to derive any other page). */
export async function referenceCatalogue(
  db: Prisma.TransactionClient,
  locale: Locale,
  query: SearchParams,
): Promise<CatalogueResult & { all: string[] }> {
  const filters = parseFilters(query);
  const names = normalizeSearch(filters.search)
    ? await db.card.findMany({
        where: { status: "published" },
        select: {
          id: true,
          bank: { select: { nameAr: true, nameEn: true } },
          translations: { select: { name: true } },
        },
      })
    : [];
  const searchWhere = buildSearchWhere(names, filters.search);
  const rows = await db.card.findMany({
    where: published(buildCardWhere(filters, searchWhere)),
    // The only change from the old page: it left the order of exact ties (same bank and card
    // name) to the database, so ties came out in no particular order. The SQL catalogue breaks
    // ties by id so pages never overlap; reading rows by id makes the stable sort below agree.
    orderBy: { id: "asc" },
    select: {
      id: true,
      rewardType: true,
      bank: { select: { nameAr: true, nameEn: true, entryUrls: { select: { url: true } } } },
      source: { select: { url: true } },
      verifiedAt: true,
      fee: { select: { annualFee: true } },
      translations: { where: { locale }, select: { name: true } },
      rewardTiers: {
        orderBy: { sortOrder: "asc" },
        select: {
          rewardType: true,
          spendingCategory: true,
          rate: true,
          rateUnit: true,
          minSpend: true,
        },
      },
    },
  });
  const count = async (where: Prisma.CardWhereInput | null) =>
    where ? db.card.count({ where: published(where) }) : 0;
  const sorted = toCardList(rows, locale, parseSort(query));
  const page = paginate(sorted, parsePage(query));
  return {
    all: sorted.map((card) => card.id),
    ids: page.items.map((card) => card.id),
    total: page.total,
    page: page.page,
    pageCount: page.pageCount,
    start: page.start,
    end: page.end,
    unknownFee: await count(buildUnknownFeeWhere(filters, searchWhere)),
    unknownIncome: await count(buildUnknownIncomeWhere(filters, searchWhere)),
    unknownSharia: await count(buildUnknownShariaWhere(filters, searchWhere)),
  };
}
