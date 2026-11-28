"use server";
import { redirect } from "next/navigation";
import { parseCardForm, type CardFormErrors } from "@sift/schema";
import { AccessDenied, requireAdmin } from "@/lib/auth/guards";
import { saveCard } from "@/lib/admin/cards";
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
