import Link from "next/link";
import { notFound } from "next/navigation";
import { findCrawlRun } from "@sift/db";
import { requireAdminPage } from "@/lib/admin/access";
import { formatDate } from "@/lib/format";
import { getMessages, isLocale } from "@/lib/i18n";
import { textLink } from "@/components/auth/styles";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const WHEN = {
  day: "numeric",
  month: "long",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
} as const;

/** One crawl run (S-29): its record beside the previous successful run, and every error with its URL. */
export default async function RunPage({
  params,
}: {
  params: Promise<{ locale: string; runId: string }>;
}) {
  const { locale, runId } = await params;
  if (!isLocale(locale)) notFound();
  await requireAdminPage(locale);
  const run = await findCrawlRun(runId);
  if (!run) notFound();
  const copy = getMessages(locale).admin.runs;
  const rows: Array<[string, string | number, string | number | null]> = [
    [copy.colPages, run.pagesFetched, run.previous?.pagesFetched ?? null],
    [copy.colFound, run.candidatesFound, run.previous?.candidatesFound ?? null],
    [copy.colRequests, run.requestsCreated, null],
    [copy.colErrors, run.errorCount, null],
    [copy.rejected, run.discovery.rejected ?? 0, null],
    [copy.pending, run.discovery.pending ?? 0, null],
  ];
  return (
    <section aria-labelledby="run-heading" className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link className={`${textLink} self-start`} href={`/${locale}/admin/runs`}>
          {copy.back}
        </Link>
        <h1 id="run-heading" className="text-title font-bold text-start">
          {locale === "ar" ? run.bank.nameAr : run.bank.nameEn} ·{" "}
          {formatDate(run.startedAt, locale, WHEN)}
        </h1>
        <p className="text-start">
          {copy.status[run.status]} · {copy.trigger[run.trigger]}
          {run.finishedAt && ` · ${copy.finished} ${formatDate(run.finishedAt, locale, WHEN)}`}
        </p>
        {run.error && (
          <p
            role="note"
            className="rounded-md border border-graphite bg-white p-4 text-start font-medium"
          >
            {run.error}
          </p>
        )}
      </div>
      <div className="overflow-x-auto rounded-md border border-line bg-white">
        <table className="w-full text-label">
          <thead>
            <tr className="border-b border-line">
              <th scope="col" className="p-3 text-start">
                {copy.measure}
              </th>
              <th scope="col" className="p-3 text-start">
                {copy.thisRun}
              </th>
              <th scope="col" className="p-3 text-start">
                {run.previous
                  ? `${copy.previous} (${formatDate(run.previous.startedAt, locale, WHEN)})`
                  : copy.noPrevious}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([label, now, before]) => (
              <tr key={label} className="border-b border-line last:border-0">
                <th scope="row" className="p-3 text-start font-medium">
                  {label}
                </th>
                <td className="p-3">{now}</td>
                <td className="p-3">{before ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-col gap-2">
        <h2 className="text-h2 font-semibold text-start">
          {copy.errorsHeading} ({run.errorCount})
        </h2>
        {run.errors.length === 0 ? (
          <p className="text-start">{copy.noErrors}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {run.errors.map((e, i) => (
              <li
                key={`${e.url}-${i}`}
                className="rounded-md border border-line bg-white p-3 text-label"
              >
                <bdi dir="ltr" className="block break-all font-medium">
                  {e.url}
                </bdi>
                <bdi dir="ltr" className="block text-platinum-deep">
                  {e.detail}
                </bdi>
              </li>
            ))}
          </ul>
        )}
        {run.errorCount > run.errors.length && (
          <p className="text-start text-label text-platinum-deep">
            {copy.moreErrors.replace("{count}", String(run.errorCount - run.errors.length))}
          </p>
        )}
      </div>
    </section>
  );
}
