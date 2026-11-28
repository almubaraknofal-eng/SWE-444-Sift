import type { Locale } from "@sift/schema";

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
 * Where a form returns the visitor after a change: a path on this site in the same locale, or the
 * catalogue. Never another site, never a protocol-relative or backslash URL.
 */
export function safeLocalPath(value: unknown, locale: Locale): string {
  const fallback = `/${locale}`;
  if (typeof value !== "string" || value.length > 2048) return fallback;
  if (!value.startsWith(`/${locale}`)) return fallback;
  const next = value.charAt(locale.length + 1);
  if (next !== "" && next !== "/" && next !== "?" && next !== "#") return fallback;
  if (value.startsWith("//") || value.includes("\\")) return fallback;
  if (Array.from(value).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) {
    return fallback;
  }
  return value;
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
