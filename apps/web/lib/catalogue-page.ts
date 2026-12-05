import {
  countCatalogueCards,
  countUnknownValueCards,
  findCatalogueCards,
  type CatalogueDb,
  type UnknownValueFilter,
} from "@sift/db";
import type { Locale } from "@sift/schema";
import { toCardItems, type CardListItem } from "./catalogue";
import {
  hasFeeFilter,
  hasIncomeFilter,
  hasShariaFilter,
  toCatalogueFilters,
  type CatalogueFilters,
} from "./filters";
import { CATALOGUE_PAGE_SIZE, pageWindow, toPage, type Page } from "./pagination";
import type { CatalogueSort } from "./sort";

/** One catalogue page and the "N cards hidden" counts shown under the filters. */
export interface CataloguePage {
  catalogue: Page<CardListItem>;
  unknownFeeCount: number;
  unknownIncomeCount: number;
  unknownShariaCount: number;
}

/**
 * Read one page of the public catalogue (SFT-47). The database searches, filters, sorts, counts
 * and pages; only the cards on the requested page are read. The total and the page's rows are
 * fetched at the same time, guessing that the requested page exists; only a page past the end
 * (a stale bookmark) costs a second read, of the last page.
 */
export async function loadCataloguePage(
  locale: Locale,
  filters: CatalogueFilters,
  sort: CatalogueSort,
  requestedPage: number,
  db?: CatalogueDb,
): Promise<CataloguePage> {
  const query = toCatalogueFilters(filters);
  const unknown = (active: boolean, filter: UnknownValueFilter) =>
    active ? countUnknownValueCards(query, filter, db) : Promise.resolve(0);
  // Cap the guess so an absurd ?page= never becomes an absurd OFFSET; it is re-read below.
  const guess = { offset: Math.min(requestedPage - 1, 1_000_000) * CATALOGUE_PAGE_SIZE };
  const [total, guessedRows, unknownFeeCount, unknownIncomeCount, unknownShariaCount] =
    await Promise.all([
      countCatalogueCards(locale, query, db),
      findCatalogueCards(locale, query, sort, { ...guess, limit: CATALOGUE_PAGE_SIZE }, db),
      unknown(hasFeeFilter(filters), "fee"),
      unknown(hasIncomeFilter(filters), "income"),
      unknown(hasShariaFilter(filters), "sharia"),
    ]);
  const window = pageWindow(total, requestedPage);
  const rows =
    window.offset === guess.offset || total === 0
      ? guessedRows
      : await findCatalogueCards(locale, query, sort, window, db);
  return {
    catalogue: toPage(window, toCardItems(rows, locale)),
    unknownFeeCount,
    unknownIncomeCount,
    unknownShariaCount,
  };
}
