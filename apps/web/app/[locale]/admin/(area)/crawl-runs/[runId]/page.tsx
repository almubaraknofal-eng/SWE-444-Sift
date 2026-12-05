import Link from "next/link";
import { notFound } from "next/navigation";
import { findCrawlRunRecord } from "@sift/db";
import { CrawlRunSummary, runMetrics, RunTime } from "@/components/admin/CrawlRunSummary";
import { textLink } from "@/components/auth/styles";
import { requireAdminPage } from "@/lib/admin/access";
import { formatNumber } from "@/lib/format";
import { getMessages, isLocale } from "@/lib/i18n";

// Isolate diagnostic text from the surrounding locale and strip embedded direction overrides.
const readable = (text: string) => text.replace(/\p{Bidi_Control}/gu, "");

export default async function CrawlRunPage({
  params,
}: {
  params: Promise<{ locale: string; runId: string }>;
}) {
  const { locale, runId } = await params;
  if (!isLocale(locale)) notFound();
  await requireAdminPage(locale);
  const run = await findCrawlRunRecord(runId);
  if (!run) notFound();
  const copy = getMessages(locale).admin.crawlRuns;
  const path = `/${locale}/admin/crawl-runs`;
  const { previous } = run;

  return (
    <section aria-labelledby="run-heading" className="flex min-w-0 flex-col gap-6">
      <div className="flex flex-col items-start gap-2">
        <Link className={textLink} href={path}>
          {copy.back}
        </Link>
        <h1 id="run-heading" className="text-title font-bold">
          {copy.detail}
        </h1>
        <p>
          <bdi>{locale === "ar" ? run.bank.nameAr : run.bank.nameEn}</bdi>
          <span className="ms-2 rounded-sm border border-line px-2 py-1 text-label">
            {copy.status[run.status]}
          </span>
        </p>
      </div>
      <CrawlRunSummary run={run} locale={locale} copy={copy} />
      <section aria-labelledby="compare-heading" className="flex flex-col gap-3">
        <h2 id="compare-heading" className="text-h2 font-semibold">
          {copy.comparison}
        </h2>
        {previous ? (
          <>
            <Link
              className={`${textLink} self-start`}
              href={`${path}/${encodeURIComponent(previous.id)}`}
            >
              {copy.previous} · <RunTime date={previous.startedAt} locale={locale} />
            </Link>
            <div className="overflow-x-auto">
              <table
                aria-labelledby="compare-heading"
                className="w-full border-collapse text-start text-label"
              >
                <thead>
                  <tr>
                    {[copy.metric, copy.current, copy.previous, copy.difference].map((label) => (
                      <th key={label} scope="col" className="border-b border-line p-2 text-start">
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {runMetrics.map((key) => (
                    <tr key={key}>
                      <th scope="row" className="border-b border-line p-2 text-start font-medium">
                        {copy.metrics[key]}
                      </th>
                      <td className="border-b border-line p-2">{formatNumber(run[key], locale)}</td>
                      <td className="border-b border-line p-2">
                        {formatNumber(previous[key], locale)}
                      </td>
                      <td className="border-b border-line p-2">
                        <bdi dir="ltr">
                          {formatNumber(run[key] - previous[key], locale, {
                            signDisplay: "exceptZero",
                          })}
                        </bdi>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <p>{copy.noPrevious}</p>
        )}
      </section>
      <section aria-labelledby="errors-heading" className="flex min-w-0 flex-col gap-3">
        <h2 id="errors-heading" className="text-h2 font-semibold">
          {copy.errors}
        </h2>
        {run.error && (
          <dl className="rounded-md border border-line bg-white p-4">
            <dt className="font-medium">{copy.runError}</dt>
            <dd className="whitespace-pre-wrap wrap-anywhere">
              <bdi>{readable(run.error)}</bdi>
            </dd>
          </dl>
        )}
        {run.errorCount > run.errors.length && (
          <p>
            {copy.partialErrors
              .replace("{shown}", formatNumber(run.errors.length, locale))
              .replace("{total}", formatNumber(run.errorCount, locale))}
          </p>
        )}
        {run.errors.length > 0 ? (
          <ul className="flex flex-col gap-2">
            {run.errors.map(({ url, detail }, index) => (
              <li key={index} className="rounded-md border border-line bg-white p-4 wrap-anywhere">
                <p className="font-medium">
                  <bdi dir="ltr">{readable(url)}</bdi>
                </p>
                <p className="whitespace-pre-wrap">
                  <bdi>{readable(detail)}</bdi>
                </p>
              </li>
            ))}
          </ul>
        ) : (
          <p>{copy.noErrors}</p>
        )}
      </section>
    </section>
  );
}
