import Link from "next/link";
import { notFound } from "next/navigation";
import { countCrawlRuns, listCrawlRuns } from "@sift/db";
import { CrawlRunSummary } from "@/components/admin/CrawlRunSummary";
import { secondaryButton, textLink } from "@/components/auth/styles";
import { requireAdminPage } from "@/lib/admin/access";
import type { SearchParams } from "@/lib/filters";
import { formatNumber } from "@/lib/format";
import { getMessages, isLocale } from "@/lib/i18n";
import { pageWindow, parsePage } from "@/lib/pagination";

export default async function CrawlRunsPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  await requireAdminPage(locale);
  const copy = getMessages(locale).admin.crawlRuns;
  const requested = parsePage(await searchParams);
  const window = pageWindow(await countCrawlRuns(), requested, 20);
  const runs = await listCrawlRuns(window);
  const path = `/${locale}/admin/crawl-runs`;

  return (
    <section aria-labelledby="runs-heading" className="flex flex-col gap-5">
      <h1 id="runs-heading" className="text-title font-bold">
        {copy.heading}
      </h1>
      {runs.length === 0 ? (
        <p className="rounded-md border border-line bg-white p-6">{copy.empty}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {runs.map((run) => (
            <li
              key={run.id}
              className="flex flex-col gap-3 rounded-md border border-line bg-white p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="font-semibold">
                  <bdi>{locale === "ar" ? run.bank.nameAr : run.bank.nameEn}</bdi>
                  <span className="ms-2 rounded-sm border border-line px-2 py-1 text-label font-normal">
                    {copy.status[run.status]}
                  </span>
                </p>
                <Link className={textLink} href={`${path}/${encodeURIComponent(run.id)}`}>
                  {copy.inspect}
                </Link>
              </div>
              <CrawlRunSummary run={run} locale={locale} copy={copy} />
            </li>
          ))}
        </ul>
      )}
      {window.pageCount > 1 && (
        <nav aria-label={copy.pagination} className="flex flex-wrap items-center gap-4">
          {window.page > 1 && (
            <Link
              rel="prev"
              href={window.page === 2 ? path : `${path}?page=${window.page - 1}`}
              className={secondaryButton}
            >
              {copy.previousPage}
            </Link>
          )}
          <p>
            {copy.pageStatus
              .replace("{page}", formatNumber(window.page, locale))
              .replace("{total}", formatNumber(window.pageCount, locale))}
          </p>
          {window.page < window.pageCount && (
            <Link rel="next" href={`${path}?page=${window.page + 1}`} className={secondaryButton}>
              {copy.nextPage}
            </Link>
          )}
        </nav>
      )}
    </section>
  );
}
