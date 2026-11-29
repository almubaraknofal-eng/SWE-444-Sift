"use server";
import { redirect } from "next/navigation";
import { parseCardForm, type CardFormErrors } from "@sift/schema";
import { AccessDenied, requireAdmin } from "@/lib/auth/guards";
import { changeCardStatus, saveCard } from "@/lib/admin/cards";
import { isLocale, type Locale } from "@/lib/locale";

export type CardFormState = {
  errors: CardFormErrors;
  formError: "unavailable" | "forbidden" | "invalid" | null;
};

/**
 * Save the card form. Re-checks the administrator role on the server for THIS request: the
 * form being visible proves nothing. `intent` is "draft" (save) or "publish" (save and publish).
 */
export async function saveCardAction(
  locale: Locale,
  cardId: string | null,
  _previous: CardFormState,
  form: FormData,
): Promise<CardFormState> {
  if (!isLocale(locale)) return { errors: {}, formError: "unavailable" };
  try {
    await requireAdmin();
  } catch (error) {
    if (error instanceof AccessDenied) return { errors: {}, formError: "forbidden" };
    throw error;
  }

  let payload: unknown;
  try {
    payload = JSON.parse(String(form.get("payload") ?? ""));
  } catch {
    return { errors: {}, formError: "unavailable" };
  }
  const parsed = parseCardForm(payload);
  if (!parsed.ok) return { errors: parsed.errors, formError: "invalid" };

  const result = await saveCard(cardId, parsed.values, form.get("intent") === "publish");
  if (!result.ok) return { errors: result.errors, formError: result.formError ?? "invalid" };
  redirect(`/${locale}/admin/cards?saved=${result.cardId}`);
}

/**
 * Publish, archive or restore a card from the admin list. Re-checks the administrator role on
 * the server, then returns to the list with the outcome in the query string.
 */
export async function changeCardStatusAction(locale: Locale, form: FormData): Promise<void> {
  if (!isLocale(locale)) return;
  try {
    await requireAdmin();
  } catch (error) {
    if (error instanceof AccessDenied) redirect(`/${locale}/admin/login`);
    throw error;
  }
  const cardId = String(form.get("cardId") ?? "");
  const change = form.get("change");
  if (change !== "publish" && change !== "archive" && change !== "restore") return;
  const result = await changeCardStatus(cardId, change);
  const query = result.ok ? `changed=${change}` : `refused=${result.error}`;
  redirect(`/${locale}/admin/cards?${query}&card=${encodeURIComponent(cardId)}`);
}
