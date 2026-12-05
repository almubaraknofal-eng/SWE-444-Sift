import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@sift/db";
import { getMessages, getTranslator, isLocale } from "@/lib/i18n";
import { checkVerification } from "@/lib/email/verification";
import { AuthShell } from "@/components/auth/AuthShell";
import { AuthNotice } from "@/components/auth/AuthNotice";
import { primaryButton, secondaryButton } from "@/components/auth/styles";
import { confirmEmail } from "./actions";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Confirm an email address (S-53). Opening the link only checks it. The account is confirmed
 * when the person presses the button, so a mail scanner that opens links cannot use one up.
 */
export default async function VerifyEmailPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ token?: string; status?: string }>;
}) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const { token, status } = await searchParams;
  const t = getTranslator(locale);
  const copy = getMessages(locale).auth;
  const state = status ?? (await checkVerification(prisma, token));

  return (
    <AuthShell locale={locale} copy={copy} title={t("notifications.verifyTitle")} description="">
      {state === "valid" && (
        <form action={confirmEmail} className="grid gap-4">
          <p>{t("notifications.verifyIntro")}</p>
          <input type="hidden" name="locale" value={locale} />
          <input type="hidden" name="token" value={token} />
          <button type="submit" className={primaryButton}>
            {t("notifications.verifyButton")}
          </button>
        </form>
      )}
      {state === "done" && <AuthNotice tone="success">{t("notifications.verifyDone")}</AuthNotice>}
      {state === "expired" && (
        <AuthNotice tone="error">
          {t("notifications.verifyExpired")} {t("notifications.verifyResendHint")}
        </AuthNotice>
      )}
      {state !== "valid" && state !== "done" && state !== "expired" && (
        <AuthNotice tone="error">
          {t("notifications.verifyInvalid")} {t("notifications.verifyResendHint")}
        </AuthNotice>
      )}
      {state !== "valid" && (
        <p className="mt-6">
          <Link className={secondaryButton} href={`/${locale}/account`}>
            {t("notifications.toAccount")}
          </Link>
        </p>
      )}
    </AuthShell>
  );
}
