import "server-only";
import { cookies } from "next/headers";
import { findPublishedCardSummaries, findShortlistCardIds } from "@sift/db";
import { auth } from "@/lib/auth/server";
import { COMPARE_COOKIE, inSelectionOrder, parseCompareCookie } from "@/lib/compare";
import type { Locale } from "@/lib/locale";

/** One selected card as the comparison tray shows it. */
export interface SelectedCard {
  id: string;
  name: string;
  bankName: string;
}

/** What a page needs to draw the compare and shortlist controls. */
export interface SelectionState {
  /** Selected published cards, in the order they were added (at most COMPARE_LIMIT). */
  compared: SelectedCard[];
  /** True when a user is signed in; shortlist buttons then save instead of asking to sign in. */
  signedIn: boolean;
  /** Ids on the signed-in user's shortlist (empty when signed out). */
  savedIds: ReadonlySet<string>;
}

export const EMPTY_SELECTION: SelectionState = {
  compared: [],
  signedIn: false,
  savedIds: new Set(),
};

/**
 * Read the comparison cookie and, for a signed-in user, their shortlist. Cards that are no longer
 * published, or have no name in this locale, are left out of the comparison here.
 */
export async function loadSelectionState(locale: Locale): Promise<SelectionState> {
  const jar = await cookies();
  const ids = parseCompareCookie(jar.get(COMPARE_COOKIE)?.value);
  const [summaries, session] = await Promise.all([
    findPublishedCardSummaries(ids, locale),
    auth().catch(() => null),
  ]);
  const compared = inSelectionOrder(ids, summaries).flatMap((row) => {
    const name = row.translations[0]?.name;
    if (!name) return [];
    return [{ id: row.id, name, bankName: locale === "ar" ? row.bank.nameAr : row.bank.nameEn }];
  });
  const userId = session?.user?.id;
  const savedIds = userId ? new Set(await findShortlistCardIds(userId)) : new Set<string>();
  return { compared, signedIn: Boolean(userId), savedIds };
}
