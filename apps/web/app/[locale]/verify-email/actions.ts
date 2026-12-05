"use server";
import { redirect } from "next/navigation";
import { prisma } from "@sift/db";
import { confirmVerification } from "@/lib/email/verification";
import { isLocale } from "@/lib/locale";

/** The "Confirm my email" button (S-53). The token is used up here, never on page load. */
export async function confirmEmail(form: FormData): Promise<void> {
  const locale = form.get("locale");
  if (typeof locale !== "string" || !isLocale(locale)) redirect("/");
  const state = await confirmVerification(prisma, form.get("token"));
  redirect(`/${locale}/verify-email?status=${state === "valid" ? "done" : state}`);
}
