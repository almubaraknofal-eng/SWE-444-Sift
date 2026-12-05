import { safeReturnTo } from "@/lib/auth/return-to";
import type { Locale } from "@/lib/locale";

/**
 * Card comparison (SFT-35). A visitor needs no account, so the selection lives in one cookie:
 * it follows them from the catalogue to card pages and back, survives a language switch, and the
 * server reads it on every page that shows the tray or the table. It only ever holds card ids;
 * which cards are still published is decided when the cards are read from the database.
 */

/** Cookie holding the selected card ids, comma-separated, in the order they were added. */
export const COMPARE_COOKIE = "sift_compare";

/** The most cards that can be compared at once. */
export const COMPARE_LIMIT = 4;

/** How long a selection is kept without a visit: 30 days. */
export const COMPARE_COOKIE_MAX_AGE = 60 * 60 * 24 * 30;

/** A card id as the database issues them (cuid or seed id). Anything else is ignored. */
const CARD_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function isCardId(value: unknown): value is string {
  return typeof value === "string" && CARD_ID.test(value);
}

/**
 * Read the cookie: valid ids only, no duplicates, at most COMPARE_LIMIT, first-added first.
 * A tampered or old cookie never breaks a page; bad entries are dropped.
 */
export function parseCompareCookie(value: string | undefined | null): string[] {
  if (!value) return [];
  const ids: string[] = [];
  for (const raw of value.split(",")) {
    const id = raw.trim();
    if (isCardId(id) && !ids.includes(id)) ids.push(id);
    if (ids.length === COMPARE_LIMIT) break;
  }
  return ids;
}

export function serializeCompare(ids: string[]): string {
  return ids.join(",");
}

export type CompareOutcome = "added" | "already" | "full" | "removed" | "cleared";

export interface CompareChange {
  ids: string[];
  outcome: CompareOutcome;
}

/**
 * Add a card. A full selection is left exactly as it was ("full"): nothing is ever dropped to make
 * room, so the visitor decides which card to remove.
 */
export function addToCompare(ids: string[], id: string): CompareChange {
  if (ids.includes(id)) return { ids, outcome: "already" };
  if (ids.length >= COMPARE_LIMIT) return { ids, outcome: "full" };
  return { ids: [...ids, id], outcome: "added" };
}

export function removeFromCompare(ids: string[], id: string): CompareChange {
  return { ids: ids.filter((existing) => existing !== id), outcome: "removed" };
}

/** Keep the selection's order when the database returns rows in any order. */
export function inSelectionOrder<T extends { id: string }>(ids: string[], rows: T[]): T[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => {
    const row = byId.get(id);
    return row ? [row] : [];
  });
}

/**
 * Where a comparison form returns the visitor after a change. This reuses the same
 * same-origin validator as sign-in (`safeReturnTo`, SFT-39): another site, a protocol-relative or
 * backslash URL, control characters and encoded separators are all refused. The only difference
 * is the fallback: the catalogue rather than the account page, since these forms are public.
 */
export function returnPath(value: unknown, locale: Locale): string {
  const accountFallback = `/${locale}/account`;
  const safe = safeReturnTo(value, locale);
  return safe === accountFallback && value !== accountFallback ? `/${locale}` : safe;
}

/** The current page as a return path: `/ar/cards/x` or `/en?sort=fee&reward=cashback`. */
export function currentPath(
  pathname: string,
  query: Record<string, string | string[] | undefined> = {},
): string {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    if (value === undefined) continue;
    for (const v of Array.isArray(value) ? value : [value]) search.append(name, v);
  }
  const text = search.toString();
  return text ? `${pathname}?${text}` : pathname;
}

/**
 * True when the values in one comparison row are not all the same, so the row is marked as a
 * difference. One card on its own has nothing to differ from.
 */
export function rowDiffers(keys: string[]): boolean {
  return keys.length > 1 && new Set(keys).size > 1;
}

/** One reward-tier row of the comparison: the same spending category (and level) on every card. */
export interface AlignedTierRow<T> {
  category: string;
  /** 1-based position among a card's tiers in this category (for spend-based levels). */
  level: number;
  /** How many levels this category has on the card with the most; 1 means "no levels". */
  levels: number;
  /** The matching tier on each card, in card order; undefined when that card has none. */
  tiers: (T | undefined)[];
}

/**
 * Line reward tiers up across cards (SFT-36) so each row compares like with like: dining with
 * dining, the second general-spending level with the second, rather than "tier 1 with tier 1"
 * when those are different categories. Categories keep the order they first appear in (cards in
 * selection order, tiers in each card's published order); levels inside a category stay in order.
 */
export function alignRewardTiers<T extends { spendingCategory: string }>(
  cards: T[][],
): AlignedTierRow<T>[] {
  const order: string[] = [];
  const levels = new Map<string, number>();
  const placed = cards.map((tiers) => {
    const seen = new Map<string, number>();
    const byKey = new Map<string, T>();
    for (const tier of tiers) {
      const category = tier.spendingCategory;
      const level = (seen.get(category) ?? 0) + 1;
      seen.set(category, level);
      byKey.set(`${category}#${level}`, tier);
      if (!order.includes(category)) order.push(category);
      levels.set(category, Math.max(levels.get(category) ?? 0, level));
    }
    return byKey;
  });
  return order.flatMap((category) => {
    const count = levels.get(category) ?? 1;
    return Array.from({ length: count }, (_, index) => ({
      category,
      level: index + 1,
      levels: count,
      tiers: placed.map((byKey) => byKey.get(`${category}#${index + 1}`)),
    }));
  });
}
