"use server";

import { confirmCardUrlMatch } from "@sift/db";
import { redirect } from "next/navigation";
import { AccessDenied, requireAdmin } from "@/lib/auth/guards";
import { isLocale, type Locale } from "@/lib/locale";

export async function confirmCardUrlMatchAction(locale: Locale, form: FormData): Promise<void> {
  if (!isLocale(locale)) return;
  const reviewer = await requireAdmin().catch((error: unknown) => {
    if (error instanceof AccessDenied) redirect(`/${locale}/admin/login`);
    throw error;
  });
  const id = form.get("matchId");
  const confirmed =
    typeof id === "string" && id.length > 0 && (await confirmCardUrlMatch(id, reviewer.id));
  redirect(`/${locale}/admin/cards/identity?result=${confirmed ? "confirmed" : "unavailable"}`);
}
