"use server";
import { redirect } from "next/navigation";
import { parseBankForm, type BankFormErrors, type BankFormInput } from "@sift/schema";
import { AccessDenied, requireAdmin } from "@/lib/auth/guards";
import { createBank } from "@/lib/admin/banks";
import { isLocale, type Locale } from "@/lib/locale";

export type BankFormState = {
  values: BankFormInput | null;
  errors: BankFormErrors;
  formError: "forbidden" | "invalid" | "unavailable" | null;
  existing: { id: string; name: string } | null;
};

/** Register a bank. Re-checks the administrator role on the server for this request. */
export async function createBankAction(
  locale: Locale,
  _previous: BankFormState,
  form: FormData,
): Promise<BankFormState> {
  const empty = { values: null, errors: {}, existing: null };
  if (!isLocale(locale)) return { ...empty, formError: "unavailable" };
  try {
    await requireAdmin();
  } catch (error) {
    if (error instanceof AccessDenied) return { ...empty, formError: "forbidden" };
    throw error;
  }
  const values: BankFormInput = {
    nameAr: String(form.get("nameAr") ?? ""),
    nameEn: String(form.get("nameEn") ?? ""),
    siteUrlAr: String(form.get("siteUrlAr") ?? ""),
    siteUrlEn: String(form.get("siteUrlEn") ?? ""),
    crawlCadenceDays: String(form.get("crawlCadenceDays") ?? ""),
  };
  const parsed = parseBankForm(values);
  if (!parsed.ok) return { values, errors: parsed.errors, formError: "invalid", existing: null };

  const result = await createBank(parsed.values);
  if (!result.ok)
    return {
      values,
      errors: result.errors,
      formError: "invalid",
      existing: result.existing
        ? {
            id: result.existing.id,
            name: locale === "ar" ? result.existing.nameAr : result.existing.nameEn,
          }
        : null,
    };
  redirect(`/${locale}/admin/banks/${result.bankId}?registered=1`);
}
