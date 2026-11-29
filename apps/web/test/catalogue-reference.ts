/**
 * The catalogue pipeline as it worked before SFT-47, kept as the reference the database-side
 * catalogue must agree with (lib/catalogue-db.test.ts). It loads every matching published card,
 * then searches, sorts and pages in JavaScript: correct, but it reads the whole catalogue on
 * every request. Test-only; never imported by the app.
 */
import type { Locale, Prisma } from "@sift/db";
import { toCardList } from "@/lib/catalogue";
import {
  buildCardWhere,
  buildUnknownFeeWhere,
  buildUnknownIncomeWhere,
  buildUnknownShariaWhere,
  parseFilters,
  type SearchParams,
} from "@/lib/filters";
import { paginate, parsePage } from "@/lib/pagination";
import { buildSearchWhere, normalizeSearch } from "@/lib/search";
import { parseSort } from "@/lib/sort";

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

export async function referenceCatalogue(
  db: Prisma.TransactionClient,
  locale: Locale,
  query: SearchParams,
): Promise<CatalogueResult> {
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
  const page = paginate(toCardList(rows, locale, parseSort(query)), parsePage(query));
  return {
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
