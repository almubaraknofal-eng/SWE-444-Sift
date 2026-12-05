import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import type { Metadata } from "next";
import { findShortlist } from "@sift/db";
import { updateShortlist } from "./actions";
import { LocaleSwitch } from "@/components/LocaleSwitch";
import { Riyal } from "@/components/Riyal";
import { actionButton, activeButton } from "@/components/CardActions";
import { AccessDenied, requireUser, type Identity } from "@/lib/auth/guards";
import { authHref } from "@/lib/auth/return-to";
import { cardHref } from "@/lib/catalogue";
import { getTranslator, isLocale } from "@/lib/i18n";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  return isLocale(locale) ? { title: getTranslator(locale)("shortlist.title") } : {};
}

/**
 * The signed-in user's shortlist (SFT-43). It is stored with the account, so it is the same on
 * every device. A saved card that is no longer published stays on the list, marked "no longer
 * available", so it never vanishes without explanation. The user is re-checked on the server.
 */
export default async function ShortlistPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  let identity: Identity;
  try {
    identity = await requireUser();
  } catch (error) {
    if (!(error instanceof AccessDenied)) throw error;
    redirect(`${authHref("login", `/${locale}/shortlist`, locale)}&reason=signin`);
  }
  const t = getTranslator(locale);
  const entries = await findShortlist(identity.id, locale);
  const returnTo = `/${locale}/shortlist`;

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-page flex-col px-6">
      <header className="flex flex-wrap items-center justify-between gap-4 py-6">
        <Link href={`/${locale}`} className="underline underline-offset-4">
          {t("cardDetail.back")}
        </Link>
        <LocaleSwitch
          locale={locale}
          label={t("localeSwitch.label")}
          ariaLabel={t("localeSwitch.ariaLabel")}
        />
      </header>
      <main id="main" className="flex w-full max-w-3xl flex-col gap-6 pt-6 pb-16">
        <div className="flex flex-col gap-2">
          <h1 className="text-title text-start">{t("shortlist.title")}</h1>
          <p className="text-start text-platinum-deep">{t("shortlist.intro")}</p>
        </div>

        {entries.length === 0 ? (
          <div className="flex flex-col items-start gap-4 rounded-md border border-line bg-white p-6">
            <p className="text-start">{t("shortlist.empty")}</p>
            <Link href={`/${locale}`} className={activeButton}>
              {t("shortlist.browse")}
            </Link>
          </div>
        ) : (
          <>
            <p className="text-label text-start text-platinum-deep">
              {t("shortlist.count", { count: entries.length })}
            </p>
            <ul className="flex flex-col gap-3">
              {entries.map((entry) => {
                const published = entry.card.status === "published";
                const name = entry.card.translations[0]?.name ?? t("shortlist.unnamed");
                const bank = locale === "ar" ? entry.card.bank.nameAr : entry.card.bank.nameEn;
                const fee = entry.card.fee?.annualFee;
                return (
                  <li
                    key={entry.cardId}
                    className="flex flex-col gap-3 rounded-md border border-line bg-white p-5 sm:flex-row sm:items-start sm:justify-between"
                  >
                    <div className="flex min-w-0 flex-col gap-1">
                      <h2 className="text-start font-semibold">
                        {published ? (
                          <Link
                            href={cardHref(locale, entry.cardId)}
                            className="underline underline-offset-4"
                          >
                            {name}
                          </Link>
                        ) : (
                          <span className="text-platinum-deep">{name}</span>
                        )}
                      </h2>
                      <p className="text-label text-start text-platinum-deep">{bank}</p>
                      {published ? (
                        <p className="text-label text-start">
                          {t("catalogue.annualFee")}:{" "}
                          {fee === null || fee === undefined ? (
                            t("catalogue.notPublished")
                          ) : (
                            <Riyal value={Number(fee.toString())} locale={locale} />
                          )}
                        </p>
                      ) : (
                        <div className="flex flex-col gap-1">
                          <p className="w-fit rounded-sm border border-graphite ps-2 pe-2 text-label font-semibold">
                            {t("shortlist.unavailable")}
                          </p>
                          <p className="text-label text-start text-platinum-deep">
                            {t("shortlist.unavailableNote")}
                          </p>
                        </div>
                      )}
                    </div>
                    <form action={updateShortlist} className="shrink-0">
                      <input type="hidden" name="locale" value={locale} />
                      <input type="hidden" name="cardId" value={entry.cardId} />
                      <input type="hidden" name="intent" value="remove" />
                      <input type="hidden" name="returnTo" value={returnTo} />
                      <button
                        type="submit"
                        className={actionButton}
                        aria-label={t("shortlist.removeNamed", { name })}
                      >
                        {t("shortlist.remove")}
                      </button>
                    </form>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </main>
    </div>
  );
}
