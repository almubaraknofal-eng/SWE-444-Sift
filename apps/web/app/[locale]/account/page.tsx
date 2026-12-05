import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { prisma } from "@sift/db";
import { requireUser, AccessDenied, type Identity } from "@/lib/auth/guards";
import { authHref } from "@/lib/auth/return-to";
import { getMessages, getTranslator, isLocale } from "@/lib/i18n";
import { notificationStatus } from "@/lib/email/preferences";
import { AuthNotice } from "@/components/auth/AuthNotice";
import { AuthShell } from "@/components/auth/AuthShell";
import { AuthIcon } from "@/components/auth/AuthIcon";
import { primaryButton, secondaryButton } from "@/components/auth/styles";
import { resendVerification, updateNotifications } from "./actions";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const NOTICES = {
  saved: ["notifications.saved", "success"],
  resent: ["notifications.resent", "success"],
  resendWait: ["notifications.resendWait", "neutral"],
  verified: ["notifications.verified", "success"],
  error: ["auth.errors.unavailable", "error"],
} as const;

export default async function AccountPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ notice?: string }>;
}) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  let identity: Identity;
  try {
    identity = await requireUser();
  } catch (error) {
    if (!(error instanceof AccessDenied)) throw error;
    redirect(`${authHref("login", `/${locale}/account`, locale)}&reason=signin`);
  }
  const copy = getMessages(locale).auth;
  const t = getTranslator(locale);
  const status = await notificationStatus(prisma, identity.id);
  const noticeKey = (await searchParams).notice;
  const notice =
    noticeKey && noticeKey in NOTICES ? NOTICES[noticeKey as keyof typeof NOTICES] : null;
  return (
    <AuthShell
      locale={locale}
      copy={copy}
      title={copy.account}
      description={copy.accountDescription}
      showCatalogueLink={false}
    >
      <div className="flex min-w-0 items-start gap-4 rounded-md border border-line p-4">
        <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-mist text-platinum-deep">
          <AuthIcon kind="lock" className="h-6 w-6" />
        </span>
        <div className="min-w-0">
          <p className="text-sm text-platinum-deep">{copy.email}</p>
          <p className="mt-1 break-all font-medium">
            <bdi dir="ltr">{identity.email}</bdi>
          </p>
        </div>
      </div>
      {status && (
        <section
          id="notifications"
          aria-labelledby="notifications-heading"
          className="mt-6 grid gap-4 rounded-md border border-line p-4"
        >
          <h2 id="notifications-heading" className="font-semibold text-graphite">
            {t("notifications.title")}
          </h2>
          <p className="text-sm leading-6 text-platinum-deep">{t("notifications.description")}</p>
          {notice && <AuthNotice tone={notice[1]}>{t(notice[0])}</AuthNotice>}
          {status.bounced ? (
            <AuthNotice tone="error">{t("notifications.bounced")}</AuthNotice>
          ) : status.verified ? (
            <p className="text-sm">{t("notifications.verified")}</p>
          ) : (
            <AuthNotice>{t("notifications.unverified")}</AuthNotice>
          )}
          {(!status.verified || status.bounced) && (
            <form action={resendVerification}>
              <input type="hidden" name="locale" value={locale} />
              <button type="submit" className={secondaryButton}>
                {t("notifications.resend")}
              </button>
            </form>
          )}
          <form action={updateNotifications} className="flex flex-wrap items-center gap-3">
            <input type="hidden" name="locale" value={locale} />
            <input type="hidden" name="enabled" value={status.optedIn ? "off" : "on"} />
            <p className="text-sm font-medium" role="status">
              {status.optedIn ? t("notifications.on") : t("notifications.off")}
            </p>
            <button type="submit" className={secondaryButton}>
              {status.optedIn ? t("notifications.turnOff") : t("notifications.turnOn")}
            </button>
          </form>
        </section>
      )}
      <nav aria-label={copy.navigation} className="mt-6 grid gap-3 sm:grid-cols-2">
        <Link className={primaryButton} href={`/${locale}`}>
          {copy.catalogue}
        </Link>
        <Link className={secondaryButton} href={`/${locale}/shortlist`}>
          {copy.shortlist}
        </Link>
        <Link className={secondaryButton} href={authHref("logout", `/${locale}/account`, locale)}>
          {copy.signOut}
        </Link>
      </nav>
    </AuthShell>
  );
}
