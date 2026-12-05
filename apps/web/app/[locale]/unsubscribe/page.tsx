import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@sift/db";
import { getMessages, getTranslator, isLocale } from "@/lib/i18n";
import { unsubscribeByToken } from "@/lib/email/preferences";
import { AuthShell } from "@/components/auth/AuthShell";
import { AuthNotice } from "@/components/auth/AuthNotice";
import { secondaryButton } from "@/components/auth/styles";
import { resubscribe } from "./actions";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * The unsubscribe link in every digest (S-55). One click, no sign-in: opening the page turns
 * notifications off. Stopping mail is always safe, so it is done on open. Turning them back on
 * needs a button press.
 */
export default async function UnsubscribePage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ token?: string; resubscribed?: string }>;
}) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const { token, resubscribed } = await searchParams;
  const t = getTranslator(locale);
  const copy = getMessages(locale).auth;
  const again = resubscribed === "1";
  const ok = again ? true : await unsubscribeByToken(prisma, token);

  return (
    <AuthShell
      locale={locale}
      copy={copy}
      title={ok && !again ? t("notifications.unsubscribeTitle") : t("notifications.title")}
      description=""
    >
      {!ok && <AuthNotice tone="error">{t("notifications.unsubscribeInvalid")}</AuthNotice>}
      {ok && again && <AuthNotice tone="success">{t("notifications.resubscribed")}</AuthNotice>}
      {ok && !again && (
        <>
          <AuthNotice tone="success">{t("notifications.unsubscribeDone")}</AuthNotice>
          <form action={resubscribe} className="mt-6">
            <input type="hidden" name="locale" value={locale} />
            <input type="hidden" name="token" value={token} />
            <button type="submit" className={secondaryButton}>
              {t("notifications.resubscribe")}
            </button>
          </form>
        </>
      )}
      <p className="mt-6">
        <Link className={secondaryButton} href={`/${locale}/account`}>
          {t("notifications.toAccount")}
        </Link>
      </p>
    </AuthShell>
  );
}
