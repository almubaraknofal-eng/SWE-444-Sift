import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdminPage } from "@/lib/admin/access";
import { listBanksWithRequests, loadQueue } from "@/lib/admin/requests";
import { formatDate } from "@/lib/format";
import { getMessages, isLocale } from "@/lib/i18n";
import { inputStyle, secondaryButton, textLink } from "@/components/auth/styles";
import { fieldLabel } from "@/lib/admin/field-label";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const WHEN = {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
} as const;

/** The review queue (S-46): every request the pipeline produced, none of it public. */
export default async function RequestsPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{
    bank?: string;
    order?: string;
    approved?: string;
    rejected?: string;
    withdrawal?: string;
  }>;
}) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  await requireAdminPage(locale);
  const copy = getMessages(locale).admin.requests;
  const query = await searchParams;
  const order = query.order === "newest" ? "newest" : "oldest";
  const [rows, banks] = await Promise.all([
    loadQueue(query.bank || undefined, order),
    listBanksWithRequests(),
  ]);
  const notice =
    query.withdrawal === "approved" || query.withdrawal === "rejected"
      ? copy.withdrawal[query.withdrawal]
      : query.approved === "published" || query.approved === "draft"
        ? copy.approved[query.approved]
        : query.rejected
          ? copy.rejected
          : null;

  return (
    <section aria-labelledby="requests-heading" className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <h1 id="requests-heading" className="text-title font-bold text-start">
          {copy.heading}
        </h1>
        <p className="max-w-2xl text-start text-platinum-deep">{copy.description}</p>
      </div>
      {notice && (
        <p role="status" className="rounded-md border border-line bg-white p-4 text-start">
          {notice}
        </p>
      )}
      <form method="get" className="flex flex-wrap items-end gap-4">
        <label className="flex flex-col gap-1 text-label font-medium">
          {copy.filterBank}
          <select name="bank" defaultValue={query.bank ?? ""} className={inputStyle}>
            <option value="">{copy.allBanks}</option>
            {banks.map((bank) => (
              <option key={bank.id} value={bank.id}>
                {locale === "ar" ? bank.nameAr : bank.nameEn}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-label font-medium">
          {copy.sort}
          <select name="order" defaultValue={order} className={inputStyle}>
            <option value="oldest">{copy.oldest}</option>
            <option value="newest">{copy.newest}</option>
          </select>
        </label>
        <button type="submit" className={secondaryButton}>
          {copy.apply}
        </button>
      </form>
      {rows.length === 0 ? (
        <p className="rounded-md border border-line bg-white p-6 text-start">{copy.empty}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {rows.map((row) => (
            <li
              key={row.id}
              className="flex flex-col gap-2 rounded-md border border-line bg-white p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-start font-semibold">
                  {(row.name ?? row.cardNames[locale]) ? (
                    <bdi>{row.name ?? row.cardNames[locale]}</bdi>
                  ) : (
                    <span className="text-platinum-deep">{copy.untitled}</span>
                  )}
                  <span className="ms-2 font-normal text-platinum-deep">
                    {locale === "ar" ? row.bank.nameAr : row.bank.nameEn}
                  </span>
                </p>
                <div className="flex flex-wrap items-center gap-3">
                  <span className="rounded-sm border border-line px-2 py-1 text-label">
                    {row.kind === "withdrawal"
                      ? copy.kind.withdrawal
                      : copy.status[row.status as keyof typeof copy.status]}
                  </span>
                  {row.origin && (
                    <span className="rounded-sm border border-line px-2 py-1 text-label">
                      {copy.origin[row.origin]}
                    </span>
                  )}
                  {row.reviewStarted && (
                    <span className="rounded-sm border border-line px-2 py-1 text-label">
                      {copy.inProgress}
                    </span>
                  )}
                  <Link className={textLink} href={`/${locale}/admin/requests/${row.id}`}>
                    {copy.open}
                  </Link>
                </div>
              </div>
              <dl className="grid gap-x-6 gap-y-1 text-label sm:grid-cols-[auto_1fr]">
                <dt className="text-platinum-deep">{copy.colSource}</dt>
                <dd className="min-w-0 break-all">
                  <bdi dir="ltr">{row.source.url}</bdi>
                </dd>
                <dt className="text-platinum-deep">{copy.colExtracted}</dt>
                <dd>{formatDate(row.extractedAt, locale, WHEN)}</dd>
                <dt className="text-platinum-deep">{copy.colRun}</dt>
                <dd>
                  {row.crawlRun ? (
                    <>
                      <bdi dir="ltr">{row.crawlRun.id}</bdi> ·{" "}
                      {formatDate(row.crawlRun.startedAt, locale, WHEN)}
                    </>
                  ) : (
                    copy.noRun
                  )}
                </dd>
              </dl>
              {row.missingFields.length > 0 && (
                <p className="text-start text-label">
                  {copy.missing.replace(
                    "{fields}",
                    row.missingFields
                      .map((f) => fieldLabel(copy.review.fields, f))
                      .join(locale === "ar" ? "، " : ", "),
                  )}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
