import Link from "next/link";
import { notFound } from "next/navigation";
import { listCrawlRuns, prisma } from "@sift/db";
import { requireAdminPage } from "@/lib/admin/access";
import { formatDate } from "@/lib/format";
import { getMessages, isLocale } from "@/lib/i18n";
import { inputStyle, secondaryButton, textLink } from "@/components/auth/styles";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const WHEN = {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
} as const;

/** Signed difference against the previous successful run, e.g. "+2" or "−5". */
function delta(now: number, before: number | undefined): string | null {
  if (before === undefined) return null;
  const d = now - before;
  return d === 0 ? "±0" : d > 0 ? `+${d}` : `−${Math.abs(d)}`;
}

/** Crawl run records (S-29): what each unattended run did, beside the previous good run. */
export default async function RunsPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ bank?: string }>;
}) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  await requireAdminPage(locale);
  const copy = getMessages(locale).admin.runs;
  const { bank } = await searchParams;
  const [runs, banks] = await Promise.all([
    listCrawlRuns({ bankId: bank || undefined }),
    prisma.bank.findMany({
      orderBy: { nameEn: "asc" },
      select: { id: true, nameAr: true, nameEn: true },
    }),
  ]);
  return (
    <section aria-labelledby="runs-heading" className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <h1 id="runs-heading" className="text-title font-bold text-start">
          {copy.heading}
        </h1>
        <p className="max-w-2xl text-start text-platinum-deep">{copy.description}</p>
      </div>
      <form method="get" className="flex flex-wrap items-end gap-4">
        <label className="flex flex-col gap-1 text-label font-medium">
          {copy.bank}
          <select name="bank" defaultValue={bank ?? ""} className={inputStyle}>
            <option value="">{copy.allBanks}</option>
            {banks.map((b) => (
              <option key={b.id} value={b.id}>
                {locale === "ar" ? b.nameAr : b.nameEn}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className={secondaryButton}>
          {copy.apply}
        </button>
      </form>
      {runs.length === 0 ? (
        <p className="rounded-md border border-line bg-white p-6 text-start">{copy.empty}</p>
      ) : (
        <div className="overflow-x-auto rounded-md border border-line bg-white">
          <table className="w-full text-label">
            <caption className="sr-only">{copy.heading}</caption>
            <thead>
              <tr className="border-b border-line">
                {[
                  copy.colBank,
                  copy.colStarted,
                  copy.colStatus,
                  copy.colPages,
                  copy.colFound,
                  copy.colRequests,
                  copy.colErrors,
                ].map((label) => (
                  <th key={label} scope="col" className="p-3 text-start font-semibold">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {runs.map((run) => {
                const found = delta(run.candidatesFound, run.previous?.candidatesFound);
                const pages = delta(run.pagesFetched, run.previous?.pagesFetched);
                return (
                  <tr key={run.id} className="border-b border-line align-top last:border-0">
                    <td className="p-3">{locale === "ar" ? run.bank.nameAr : run.bank.nameEn}</td>
                    <td className="p-3">
                      <Link className={textLink} href={`/${locale}/admin/runs/${run.id}`}>
                        {formatDate(run.startedAt, locale, WHEN)}
                      </Link>
                      <span className="block text-platinum-deep">{copy.trigger[run.trigger]}</span>
                    </td>
                    <td className="p-3">{copy.status[run.status]}</td>
                    <td className="p-3">
                      {run.pagesFetched}
                      {pages && <span className="ms-1 text-platinum-deep">({pages})</span>}
                    </td>
                    <td className="p-3">
                      {run.candidatesFound}
                      {found && <span className="ms-1 text-platinum-deep">({found})</span>}
                    </td>
                    <td className="p-3">{run.requestsCreated}</td>
                    <td className="p-3">{run.errorCount}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-start text-label text-platinum-deep">{copy.deltaHint}</p>
    </section>
  );
}
