"use server";
import { redirect } from "next/navigation";
import { addToShortlist, removeFromShortlist } from "@sift/db";
import { AccessDenied, requireUser, type Identity } from "@/lib/auth/guards";
import { authHref } from "@/lib/auth/return-to";
import { isCardId, safeLocalPath } from "@/lib/compare";
import { isLocale } from "@/lib/locale";

/**
 * Save or remove a card on the signed-in user's shortlist (SFT-42). Fields: locale, intent
 * (add | remove), cardId, returnTo.
 *
 * The user is re-read from the server session here, never taken from the form, so nobody can
 * change another person's shortlist. A visitor who is not signed in (or whose session expired) is
 * sent to sign in and then back to the same page.
 */
export async function updateShortlist(form: FormData): Promise<void> {
  const locale = form.get("locale");
  if (typeof locale !== "string" || !isLocale(locale)) redirect("/");
  const intent = form.get("intent");
  const cardId = form.get("cardId");
  const returnTo = safeLocalPath(form.get("returnTo"), locale);

  let identity: Identity;
  try {
    identity = await requireUser();
  } catch (error) {
    if (!(error instanceof AccessDenied)) throw error;
    redirect(authHref("login", returnTo, locale));
  }

  if (isCardId(cardId)) {
    if (intent === "add") await addToShortlist(identity.id, cardId);
    else if (intent === "remove") await removeFromShortlist(identity.id, cardId);
  }
  redirect(returnTo);
}
