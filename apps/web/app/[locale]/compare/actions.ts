"use server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { countPublishedCards } from "@sift/db";
import {
  COMPARE_COOKIE,
  COMPARE_COOKIE_MAX_AGE,
  addToCompare,
  isCardId,
  parseCompareCookie,
  removeFromCompare,
  safeLocalPath,
  serializeCompare,
  type CompareChange,
} from "@/lib/compare";
import { isLocale } from "@/lib/locale";

/**
 * Change the comparison selection (SFT-35) from a plain form, so it works without JavaScript.
 * Fields: locale, intent (add | remove | clear), cardId, returnTo. After the change the visitor
 * goes back to the page they were on, which re-renders with the new selection.
 *
 * Adding a fifth card changes nothing and opens the comparison with a notice explaining the limit,
 * so a card is never dropped to make room.
 */
export async function updateComparison(form: FormData): Promise<void> {
  const locale = form.get("locale");
  if (typeof locale !== "string" || !isLocale(locale)) redirect("/");
  const intent = form.get("intent");
  const cardId = form.get("cardId");
  const returnTo = safeLocalPath(form.get("returnTo"), locale);

  const jar = await cookies();
  const ids = parseCompareCookie(jar.get(COMPARE_COOKIE)?.value);
  let change: CompareChange;

  if (intent === "clear") {
    change = { ids: [], outcome: "cleared" };
  } else if (intent === "remove" && isCardId(cardId)) {
    change = removeFromCompare(ids, cardId);
  } else if (intent === "add" && isCardId(cardId)) {
    // Only a published card can take one of the four places.
    const published = (await countPublishedCards({ id: cardId })) > 0;
    change = published ? addToCompare(ids, cardId) : { ids, outcome: "already" };
  } else {
    redirect(returnTo);
  }

  if (change.outcome === "full") redirect(`/${locale}/compare?notice=full`);

  jar.set(COMPARE_COOKIE, serializeCompare(change.ids), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: COMPARE_COOKIE_MAX_AGE,
  });
  redirect(returnTo);
}
