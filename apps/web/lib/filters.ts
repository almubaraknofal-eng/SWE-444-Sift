// Type-only imports: this module and its tests never load the Prisma client.
import type { CatalogueFilterInput, RewardType } from "@sift/db";
import { normalizeSearch } from "./search";

/**
 * The reward types a visitor can filter by, in display order. One list for both locales: the
 * labels come from `catalogue.filters.reward.<type>` in each message catalogue, so Arabic and
 * English always offer the same buckets and return the same cards. `none` is not a filter.
 */
export const FILTER_REWARD_TYPES = [
  "cashback",
  "points",
  "miles",
] as const satisfies readonly RewardType[];

export type FilterRewardType = (typeof FILTER_REWARD_TYPES)[number];

/** The catalogue filters, read from the URL query string so a filtered view can be bookmarked. */
export interface CatalogueFilters {
  /** Card or bank name, in either language. Empty = no search. */
  search: string;
  /** Reward types to show. Empty = no reward filter. Several = a union (any of them). */
  rewardTypes: FilterRewardType[];
  /** Lowest annual fee to show, in SAR. `null` = no lower bound. */
  feeMin: number | null;
  /** Highest annual fee to show, in SAR. `null` = no upper bound; `0` = free cards only. */
  feeMax: number | null;
  /** The visitor's monthly income, in SAR: show cards whose minimum is at or below it. */
  income: number | null;
  /** Show only cards the bank publishes as Sharia-compliant. `false` = no Sharia filter. */
  sharia: boolean;
}

/** Query parameter names. */
export const FILTER_PARAMS = {
  search: "q",
  reward: "reward",
  feeMin: "feeMin",
  feeMax: "feeMax",
  income: "income",
  sharia: "sharia",
} as const;

export type SearchParams = Record<string, string | string[] | undefined>;

function valuesOf(params: SearchParams, name: string): string[] {
  const value = params[name];
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

/** The first value of a parameter as a SAR amount: a finite number >= 0, or `null`. */
function amountOf(params: SearchParams, name: string): number | null {
  const raw = valuesOf(params, name)[0]?.trim();
  if (!raw) return null;
  const amount = Number(raw);
  return Number.isFinite(amount) && amount >= 0 ? amount : null;
}

/**
 * The values that switch a yes/no filter on. The form submits "1"; "true" and "on" (a checkbox
 * with no value) are accepted too, so a hand-written link works. Anything else means off.
 */
const ON_VALUES = new Set(["1", "true", "on"]);

/** The first value of a parameter as a switch: on for a recognised "on" value, otherwise off. */
function switchOf(params: SearchParams, name: string): boolean {
  const raw = valuesOf(params, name)[0]?.trim().toLowerCase();
  return raw !== undefined && ON_VALUES.has(raw);
}

function isFilterRewardType(value: string): value is FilterRewardType {
  return (FILTER_REWARD_TYPES as readonly string[]).includes(value);
}

/**
 * Read the filters from the query string. Anything unrecognised is ignored rather than rejected,
 * so an old or hand-edited link still shows the catalogue.
 */
export function parseFilters(params: SearchParams): CatalogueFilters {
  const selected = new Set(valuesOf(params, FILTER_PARAMS.reward).filter(isFilterRewardType));
  let feeMin = amountOf(params, FILTER_PARAMS.feeMin);
  let feeMax = amountOf(params, FILTER_PARAMS.feeMax);
  // A reversed range ("from 500 to 100") means the same range the other way round.
  if (feeMin !== null && feeMax !== null && feeMin > feeMax) [feeMin, feeMax] = [feeMax, feeMin];
  return {
    search: valuesOf(params, FILTER_PARAMS.search)[0]?.trim() ?? "",
    // Keep the display order, whatever order the URL lists them in.
    rewardTypes: FILTER_REWARD_TYPES.filter((type) => selected.has(type)),
    feeMin,
    feeMax,
    income: amountOf(params, FILTER_PARAMS.income),
    sharia: switchOf(params, FILTER_PARAMS.sharia),
  };
}

/** True when an annual-fee range is set. */
export function hasFeeFilter(filters: CatalogueFilters): boolean {
  return filters.feeMin !== null || filters.feeMax !== null;
}

/** True when a monthly income is set. */
export function hasIncomeFilter(filters: CatalogueFilters): boolean {
  return filters.income !== null;
}

/** True when the Sharia-compliant filter is on. */
export function hasShariaFilter(filters: CatalogueFilters): boolean {
  return filters.sharia;
}

/** True when at least one filter narrows the catalogue. */
export function hasActiveFilters(filters: CatalogueFilters): boolean {
  return (
    normalizeSearch(filters.search).length > 0 ||
    filters.rewardTypes.length > 0 ||
    hasFeeFilter(filters) ||
    hasIncomeFilter(filters) ||
    hasShariaFilter(filters)
  );
}

/**
 * The filters as the database applies them (@sift/db `catalogueConditions`, SFT-47). The search
 * is normalised here, once; stored names are normalised the same way in SQL. A blank or
 * marks-only search becomes "" (no search).
 */
export function toCatalogueFilters(filters: CatalogueFilters): CatalogueFilterInput {
  return {
    search: normalizeSearch(filters.search),
    rewardTypes: filters.rewardTypes,
    feeMin: filters.feeMin,
    feeMax: filters.feeMax,
    income: filters.income,
    sharia: filters.sharia,
  };
}
