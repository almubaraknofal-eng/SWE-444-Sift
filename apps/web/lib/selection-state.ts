import "server-only";
import { cookies } from "next/headers";
import { findPublishedCardSummaries } from "@sift/db";
import { COMPARE_COOKIE, inSelectionOrder, parseCompareCookie } from "@/lib/compare";
import type { Locale } from "@/lib/locale";

/** One selected card as the comparison tray shows it. */
export interface SelectedCard {
  id: string;
  name: string;
  bankName: string;
}

/** What a page needs to draw the per-card controls and the comparison tray. */
export interface SelectionState {
  /** Selected published cards, in the order they were added (at most COMPARE_LIMIT). */
  compared: SelectedCard[];
}

export const EMPTY_SELECTION: SelectionState = { compared: [] };

/**
 * Read the comparison cookie. Cards that are no longer published, or have no name in this
 * locale, are left out of the comparison here.
 */
export async function loadSelectionState(locale: Locale): Promise<SelectionState> {
  const jar = await cookies();
  const ids = parseCompareCookie(jar.get(COMPARE_COOKIE)?.value);
  const summaries = await findPublishedCardSummaries(ids, locale);
  const compared = inSelectionOrder(ids, summaries).flatMap((row) => {
    const name = row.translations[0]?.name;
    if (!name) return [];
    return [{ id: row.id, name, bankName: locale === "ar" ? row.bank.nameAr : row.bank.nameEn }];
  });
  return { compared };
}
