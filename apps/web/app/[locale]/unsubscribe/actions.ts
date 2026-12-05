"use server";
import { redirect } from "next/navigation";
import { prisma } from "@sift/db";
import { resubscribeByToken } from "@/lib/email/preferences";
import { isLocale } from "@/lib/locale";

/** "Turn notifications back on" on the unsubscribe page (S-55). */
export async function resubscribe(form: FormData): Promise<void> {
  const locale = form.get("locale");
  if (typeof locale !== "string" || !isLocale(locale)) redirect("/");
  const token = form.get("token");
  const ok = await resubscribeByToken(prisma, token);
  redirect(
    ok
      ? `/${locale}/unsubscribe?token=${encodeURIComponent(String(token))}&resubscribed=1`
      : `/${locale}/unsubscribe`,
  );
}
