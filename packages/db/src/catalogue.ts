import { Prisma, type Locale, type RewardType } from "@prisma/client";
import { prisma } from "./client.js";

/**
 * The client a catalogue query runs on: the shared client by default, or a transaction (the
 * SFT-47 database checks run every query inside a transaction that rolls back).
 */
export type CatalogueDb = Prisma.TransactionClient;

/**
 * Published cards for the public card list: name in one locale, both bank names, the card's main
 * reward type (its headline reward), the annual fee and the reward tiers in their published order (for the rate on each row and the rate sort).
 * `where` narrows the list; it is always combined with `status = published` here, in the
 * database, so no filter can reach a draft or archived card. The catalogue page reads one page
 * of ids with `findCatalogueCardIds` and then this, for exactly those ids.
 */
export function findPublishedCardsForList(
  locale: Locale,
  where: Prisma.CardWhereInput = {},
  db: CatalogueDb = prisma,
) {
  return db.card.findMany({
    where: { AND: [{ status: "published" }, where] },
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
}

export type PublishedCardRow = Awaited<ReturnType<typeof findPublishedCardsForList>>[number];

/** How many published cards match `where`. */
export function countPublishedCards(where: Prisma.CardWhereInput, db: CatalogueDb = prisma) {
  return db.card.count({ where: { AND: [{ status: "published" }, where] } });
}

// ─── The catalogue in SQL (SFT-47) ──────────────────────────────────────────────────────────
//
// Search, filters, sort, count and paging all run in PostgreSQL, so a request reads one page of
// cards however large the catalogue grows. The filters are the ones apps/web lib/filters.ts
// parses; their meaning (and the old in-memory implementation they must agree with) is pinned
// by apps/web lib/catalogue-db.test.ts. Indexes behind each condition: packages/db/SCHEMA.md.

/** The visitor's catalogue filters, as the database applies them. */
export interface CatalogueFilterInput {
  /**
   * Card or bank name, in either language, already normalised by the caller (apps/web
   * `normalizeSearch`). Stored names are normalised by `sift_search_normalize` in SQL, the same
   * way. Empty = no search.
   */
  search: string;
  /** Main reward type or any tier's reward type is one of these. Empty = no reward filter. */
  rewardTypes: readonly RewardType[];
  /** Annual fee range in SAR, bounds included. A card with no published fee never matches. */
  feeMin: number | null;
  feeMax: number | null;
  /** Published minimum monthly income at or below this. A NULL minimum never matches. */
  income: number | null;
  /** Only cards the bank publishes as Sharia-compliant (`true`). */
  sharia: boolean;
}

/** The filters whose hidden "not published" cards the page counts. */
export type UnknownValueFilter = "fee" | "income" | "sharia";

/** The catalogue sort orders (apps/web lib/sort.ts `SORT_ORDERS`). */
export type CatalogueSortOrder = "default" | "fee" | "rate";

/** A LIKE pattern matching `needle` anywhere, with LIKE's own wildcards matched literally. */
export function containsPattern(needle: string): string {
  return `%${needle.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/**
 * The WHERE conditions on `card c` for the filters, always starting with `status = published`.
 * `omit` leaves one filter out, for the unknown-value counts.
 */
export function catalogueConditions(
  filters: CatalogueFilterInput,
  omit?: UnknownValueFilter,
): Prisma.Sql[] {
  const and = [Prisma.sql`c.status = 'published'`];

  // Card name in either language (trigram index card_translation_name_search_idx), or bank name
  // in either language (one row per bank; read directly).
  if (filters.search) {
    const pattern = containsPattern(filters.search);
    and.push(Prisma.sql`(
      EXISTS (SELECT 1 FROM card_translation st
              WHERE st.card_id = c.id AND public.sift_search_normalize(st.name) LIKE ${pattern})
      OR EXISTS (SELECT 1 FROM bank sb
                 WHERE sb.id = c.bank_id
                   AND (public.sift_search_normalize(sb.name_ar) LIKE ${pattern}
                        OR public.sift_search_normalize(sb.name_en) LIKE ${pattern})))`);
  }

  // A union: the card's main reward type, or the type of any of its reward tiers.
  if (filters.rewardTypes.length > 0) {
    const types = [...filters.rewardTypes];
    and.push(Prisma.sql`(
      c.reward_type = ANY(${types}::reward_type[])
      OR EXISTS (SELECT 1 FROM reward_tier rt
                 WHERE rt.card_id = c.id AND rt.reward_type = ANY(${types}::reward_type[])))`);
  }

  // Comparisons with NULL are never true, so a card with no fee row or a NULL annual fee is left
  // out of a fee range, never read as 0. Same for a NULL minimum income.
  if (omit !== "fee" && (filters.feeMin !== null || filters.feeMax !== null)) {
    const bounds: Prisma.Sql[] = [];
    if (filters.feeMin !== null)
      bounds.push(Prisma.sql`fr.annual_fee >= ${filters.feeMin}::numeric`);
    if (filters.feeMax !== null)
      bounds.push(Prisma.sql`fr.annual_fee <= ${filters.feeMax}::numeric`);
    and.push(Prisma.sql`EXISTS (SELECT 1 FROM fee fr
                                WHERE fr.card_id = c.id AND ${Prisma.join(bounds, " AND ")})`);
  }
  if (omit !== "income" && filters.income !== null) {
    and.push(Prisma.sql`c.min_monthly_income <= ${filters.income}::numeric`);
  }
  // `= true`, not `IS TRUE`, so the (status, sharia_compliant) index applies. NULL (the bank
  // does not say) and false are both left out.
  if (omit !== "sharia" && filters.sharia) {
    and.push(Prisma.sql`c.sharia_compliant = true`);
  }
  return and;
}

const UNKNOWN: Record<UnknownValueFilter, Prisma.Sql> = {
  fee: Prisma.sql`NOT EXISTS (SELECT 1 FROM fee fu WHERE fu.card_id = c.id AND fu.annual_fee IS NOT NULL)`,
  income: Prisma.sql`c.min_monthly_income IS NULL`,
  sharia: Prisma.sql`c.sharia_compliant IS NULL`,
};

/** The card's name in the display locale: a card without one is not listed in that locale. */
function namedIn(locale: Locale): Prisma.Sql {
  return Prisma.sql`JOIN card_translation n
    ON n.card_id = c.id AND n.locale = ${locale}::locale AND n.name <> ''`;
}

/** How many published cards match the filters and have a name in `locale` (the list's total). */
export async function countCatalogueCards(
  locale: Locale,
  filters: CatalogueFilterInput,
  db: CatalogueDb = prisma,
): Promise<number> {
  const [row] = await db.$queryRaw<{ count: number }[]>`
    SELECT count(*)::int AS count FROM card c ${namedIn(locale)}
    WHERE ${Prisma.join(catalogueConditions(filters), " AND ")}`;
  return row?.count ?? 0;
}

/**
 * Published cards a filter hides only because the bank has not published that value: they match
 * every other filter (search included) but their annual fee, minimum income or Sharia status is
 * unknown. The page shows this count so a visitor knows those cards exist.
 */
export async function countUnknownValueCards(
  filters: CatalogueFilterInput,
  filter: UnknownValueFilter,
  db: CatalogueDb = prisma,
): Promise<number> {
  const conditions = [...catalogueConditions(filters, filter), UNKNOWN[filter]];
  const [row] = await db.$queryRaw<{ count: number }[]>`
    SELECT count(*)::int AS count FROM card c WHERE ${Prisma.join(conditions, " AND ")}`;
  return row?.count ?? 0;
}

const COLLATION: Record<Locale, Prisma.Sql> = {
  ar: Prisma.raw("public.sift_sort_ar"),
  en: Prisma.raw("public.sift_sort_en"),
};
const BANK_NAME: Record<Locale, Prisma.Sql> = {
  ar: Prisma.raw("b.name_ar"),
  en: Prisma.raw("b.name_en"),
};

/**
 * One page of the catalogue's card ids, in the visitor's order (apps/web lib/sort.ts
 * `compareCards` is the specification):
 * - every order ends with bank name, then card name, in the locale's alphabet (ICU collations
 *   sift_sort_ar / sift_sort_en, see the SFT-47 migration), then id so pages never overlap;
 * - `fee`: lowest annual fee first; a fee the bank has not published sorts last, never as 0;
 * - `rate`: grouped by the card's headline unit (the first of percent, points per SAR, miles per
 *   SAR it has), highest rate in that unit first; cards with no tiers last.
 */
export async function findCatalogueCardIds(
  locale: Locale,
  filters: CatalogueFilterInput,
  sort: CatalogueSortOrder,
  window: { offset: number; limit: number },
  db: CatalogueDb = prisma,
): Promise<string[]> {
  const rows = await db.$queryRaw<{ id: string }[]>(
    catalogueCardIdsQuery(locale, filters, sort, window),
  );
  return rows.map((row) => row.id);
}

/**
 * The SQL behind `findCatalogueCardIds`, exposed so the SFT-47 database test can `EXPLAIN` the
 * exact statement the page runs and check that every filter and sort can be served by an index.
 */
export function catalogueCardIdsQuery(
  locale: Locale,
  filters: CatalogueFilterInput,
  sort: CatalogueSortOrder,
  { offset, limit }: { offset: number; limit: number },
): Prisma.Sql {
  const collation = COLLATION[locale];
  const byName = Prisma.sql`${BANK_NAME[locale]} COLLATE ${collation},
    n.name COLLATE ${collation}, c.id`;
  let join = Prisma.empty;
  let order = byName;
  if (sort === "fee") {
    join = Prisma.sql`LEFT JOIN fee f ON f.card_id = c.id`;
    order = Prisma.sql`f.annual_fee ASC NULLS LAST, ${byName}`;
  } else if (sort === "rate") {
    // The headline unit and its highest rate, from the card's tiers (unique index on
    // reward_tier (card_id, sort_order)). A derived value over child rows, so it is computed
    // per card rather than stored; at catalogue scale this is a few hundred index lookups.
    join = Prisma.sql`LEFT JOIN LATERAL (
      SELECT unit_rank, max(rt.rate) AS max_rate
      FROM reward_tier rt,
        LATERAL (SELECT CASE rt.rate_unit WHEN 'percent' THEN 0 WHEN 'points_per_sar' THEN 1
                                          WHEN 'miles_per_sar' THEN 2 END AS unit_rank) u
      WHERE rt.card_id = c.id
      GROUP BY unit_rank ORDER BY unit_rank LIMIT 1) r ON true`;
    order = Prisma.sql`coalesce(r.unit_rank, 3), r.max_rate DESC NULLS LAST, ${byName}`;
  }
  return Prisma.sql`
    SELECT c.id FROM card c
    JOIN bank b ON b.id = c.bank_id
    ${namedIn(locale)}
    ${join}
    WHERE ${Prisma.join(catalogueConditions(filters), " AND ")}
    ORDER BY ${order}
    LIMIT ${limit} OFFSET ${offset}`;
}

/** One page of catalogue rows, in the order of `findCatalogueCardIds`. */
export async function findCatalogueCards(
  locale: Locale,
  filters: CatalogueFilterInput,
  sort: CatalogueSortOrder,
  window: { offset: number; limit: number },
  db: CatalogueDb = prisma,
): Promise<PublishedCardRow[]> {
  const ids = await findCatalogueCardIds(locale, filters, sort, window, db);
  if (ids.length === 0) return [];
  const rows = await findPublishedCardsForList(locale, { id: { in: ids } }, db);
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}

/** The detail page's fields for one locale (shared by the detail page and the comparison). */
function cardDetailSelect(locale: Locale) {
  return {
    id: true,
    rewardType: true,
    bank: { select: { nameAr: true, nameEn: true, entryUrls: { select: { url: true } } } },
    source: { select: { url: true } },
    verifiedAt: true,
    minMonthlyIncome: true,
    shariaCompliant: true,
    rewardTiers: {
      orderBy: { sortOrder: "asc" },
      select: {
        id: true,
        rewardType: true,
        spendingCategory: true,
        rate: true,
        rateUnit: true,
        cap: true,
        capPeriod: true,
        minSpend: true,
        translations: { where: { locale }, select: { condition: true } },
      },
    },
    fee: {
      select: {
        annualFee: true,
        issuanceFee: true,
        supplementaryCardFee: true,
        fxMarkupPct: true,
        cashAdvanceFee: true,
        latePaymentFee: true,
      },
    },
    translations: {
      where: { locale },
      select: {
        name: true,
        feeWaiverCondition: true,
        benefitsDescription: true,
        rewardConditions: true,
        eligibility: true,
      },
    },
  } satisfies Prisma.CardSelect;
}

/** Public detail lookup. Drafts and archived cards are excluded in the database itself. */
export function findPublishedCardById(id: string, locale: Locale, db: CatalogueDb = prisma) {
  return db.card.findFirst({
    where: { id, status: "published" },
    select: cardDetailSelect(locale),
  });
}

export type PublishedCardDetailRow = NonNullable<Awaited<ReturnType<typeof findPublishedCardById>>>;

/**
 * Several published cards with their full detail, for the comparison table (SFT-36). Unknown,
 * draft and archived ids are simply absent from the result; the caller keeps its own order.
 */
export function findPublishedCardsByIds(ids: string[], locale: Locale) {
  if (ids.length === 0) return Promise.resolve([] as PublishedCardDetailRow[]);
  return prisma.card.findMany({
    where: { id: { in: ids }, status: "published" },
    select: cardDetailSelect(locale),
  });
}

/** Name and bank of published cards, for the comparison tray (SFT-35). */
export function findPublishedCardSummaries(ids: string[], locale: Locale) {
  if (ids.length === 0) return Promise.resolve([]);
  return prisma.card.findMany({
    where: { id: { in: ids }, status: "published" },
    select: {
      id: true,
      bank: { select: { nameAr: true, nameEn: true } },
      translations: { where: { locale }, select: { name: true } },
    },
  });
}

export type PublishedCardSummaryRow = Awaited<
  ReturnType<typeof findPublishedCardSummaries>
>[number];
