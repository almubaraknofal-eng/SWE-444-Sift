import Link from "next/link";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { findPublishedCardsByIds } from "@sift/db";
import { ComparisonTable } from "@/components/ComparisonTable";
import { FinancialDisclaimer } from "@/components/FinancialDisclaimer";
import { LocaleSwitch } from "@/components/LocaleSwitch";
import { activeButton } from "@/components/CardActions";
import { COMPARE_COOKIE, COMPARE_LIMIT, inSelectionOrder, parseCompareCookie } from "@/lib/compare";
import { getTranslator, isLocale } from "@/lib/i18n";

// The selection is per visitor (a cookie) and cards can be unpublished at any time.
export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  return isLocale(locale) ? { title: getTranslator(locale)("compare.title") } : {};
}

/**
 * The comparison page (SFT-36): the selected published cards side by side. No account needed.
 * `?notice=full` is set by the compare action when a fifth card was refused.
 */
export default async function ComparePage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const t = getTranslator(locale);
  const query = await searchParams;
  const ids = parseCompareCookie((await cookies()).get(COMPARE_COOKIE)?.value);
  const cards = inSelectionOrder(ids, await findPublishedCardsByIds(ids, locale)).filter((card) =>
    card.translations[0]?.name.trim(),
  );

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
      <main id="main" className="flex min-w-0 flex-col gap-6 pt-6 pb-16">
        <div className="flex flex-col gap-2">
          <h1 className="text-title text-start">{t("compare.title")}</h1>
          {cards.length > 0 && (
            <p className="text-start text-platinum-deep">{t("compare.intro")}</p>
          )}
        </div>

        {query.notice === "full" && (
          <p role="status" className="rounded-md border border-graphite bg-white p-4 text-start">
            {t("compare.noticeFull", { limit: COMPARE_LIMIT })}
          </p>
        )}

        {cards.length === 0 ? (
          <div className="flex flex-col items-start gap-4 rounded-md border border-line bg-white p-6">
            <p className="text-start">{t("compare.empty", { limit: COMPARE_LIMIT })}</p>
            <Link href={`/${locale}`} className={activeButton}>
              {t("compare.browse")}
            </Link>
          </div>
        ) : (
          <>
            {cards.length === 1 && (
              <p className="text-start">
                {t("compare.needMore")}{" "}
                <Link href={`/${locale}`} className="underline underline-offset-4">
                  {t("compare.browse")}
                </Link>
              </p>
            )}
            <div className="rounded-md border border-line bg-white p-4">
              <FinancialDisclaimer locale={locale} />
            </div>
            <ComparisonTable locale={locale} t={t} cards={cards} />
          </>
        )}
      </main>
    </div>
  );
}
