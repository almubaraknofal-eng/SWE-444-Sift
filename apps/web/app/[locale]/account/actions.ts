"use server";
import { redirect } from "next/navigation";
import { prisma } from "@sift/db";
import { AccessDenied, requireUser, type Identity } from "@/lib/auth/guards";
import { authHref } from "@/lib/auth/return-to";
import { getMailer, siteUrl } from "@/lib/email/mailer";
import { setDigestOptIn } from "@/lib/email/preferences";
import { issueVerification } from "@/lib/email/verification";
import { isLocale, type Locale } from "@/lib/locale";

/** The signed-in user, from the server session only (never from the form). */
async function signedIn(locale: Locale): Promise<Identity> {
  try {
    return await requireUser();
  } catch (error) {
    if (!(error instanceof AccessDenied)) throw error;
    redirect(authHref("login", `/${locale}/account`, locale));
  }
}

function localeOf(form: FormData): Locale {
  const locale = form.get("locale");
  if (typeof locale !== "string" || !isLocale(locale)) redirect("/");
  return locale;
}

/** "Send the confirmation email again" (S-53). At most one email a minute. */
export async function resendVerification(form: FormData): Promise<void> {
  const locale = localeOf(form);
  const identity = await signedIn(locale);
  let notice: string;
  try {
    const result = await issueVerification(prisma, getMailer(), {
      userId: identity.id,
      baseUrl: siteUrl(),
    });
    notice = result === "wait" ? "resendWait" : result === "verified" ? "verified" : "resent";
  } catch (error) {
    console.error(
      "[email] verification resend failed:",
      error instanceof Error ? error.message : error,
    );
    notice = "error";
  }
  redirect(`/${locale}/account?notice=${notice}#notifications`);
}

/** The notifications switch on the account page (S-55). The shortlist is never touched. */
export async function updateNotifications(form: FormData): Promise<void> {
  const locale = localeOf(form);
  const identity = await signedIn(locale);
  await setDigestOptIn(prisma, identity.id, form.get("enabled") === "on");
  redirect(`/${locale}/account?notice=saved#notifications`);
}
