import Link from "next/link";
import type { WithdrawalRequestDetail } from "@sift/db";
import type { Locale } from "@/lib/locale";
import type { Messages } from "@/lib/i18n";
import { formatDate, formatNumber } from "@/lib/format";
import { inputStyle, primaryButton, secondaryButton, textLink } from "@/components/auth/styles";
import {
  approveWithdrawalAction,
  rejectWithdrawalAction,
} from "@/app/[locale]/admin/(area)/requests/actions";

const WHEN = {
  day: "numeric",
  month: "long",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
} as const;

/** A proposed withdrawal (S-36): the card, the runs that missed it, its last source page. */
export function WithdrawalReview({
  locale,
  copy,
  cardStatus,
  request,
  error,
}: {
  locale: Locale;
  copy: Messages["admin"]["requests"];
  cardStatus: Messages["admin"]["cards"]["status"];
  request: WithdrawalRequestDetail;
  error: string | null;
}) {
  const w = copy.withdrawal;
  const name =
    request.card.translations.find((t) => t.locale === locale)?.name ??
    request.card.translations[0]?.name ??
    request.card.id;
  const open = request.status === "pending";
  return (
    <section aria-labelledby="withdrawal-heading" className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link className={`${textLink} self-start`} href={`/${locale}/admin/requests`}>
          {copy.review.back}
        </Link>
        <h1 id="withdrawal-heading" className="text-title font-bold text-start">
          {w.title}
        </h1>
        <p className="max-w-2xl text-start text-platinum-deep">{w.hint}</p>
      </div>
      {error && (
        <p
          role="alert"
          className="rounded-md border border-graphite bg-white p-4 text-start font-medium"
        >
          {error}
        </p>
      )}
      <dl className="grid gap-x-6 gap-y-2 rounded-md border border-line bg-white p-4 sm:grid-cols-[auto_1fr]">
        <dt className="text-platinum-deep">{w.card}</dt>
        <dd>
          <Link className={textLink} href={`/${locale}/admin/cards/${request.card.id}`}>
            <bdi>{name}</bdi>
          </Link>
        </dd>
        <dt className="text-platinum-deep">{copy.review.bank}</dt>
        <dd>{locale === "ar" ? request.bank.nameAr : request.bank.nameEn}</dd>
        <dt className="text-platinum-deep">{w.status}</dt>
        <dd>{cardStatus[request.card.status as keyof typeof cardStatus] ?? request.card.status}</dd>
        <dt className="text-platinum-deep">{w.verifiedAt}</dt>
        <dd>{request.card.verifiedAt ? formatDate(request.card.verifiedAt, locale) : "—"}</dd>
        <dt className="text-platinum-deep">{w.lastSeen}</dt>
        <dd>
          {request.payload.lastSeenAt ? formatDate(request.payload.lastSeenAt, locale, WHEN) : "—"}
        </dd>
        {request.payload.consecutiveAbsences !== undefined && (
          <>
            <dt className="text-platinum-deep">{w.absences}</dt>
            <dd>{formatNumber(request.payload.consecutiveAbsences, locale)}</dd>
          </>
        )}
        <dt className="text-platinum-deep">{w.lastSource}</dt>
        <dd className="min-w-0 break-all">
          <a
            className={textLink}
            href={request.payload.lastSourceUrl}
            target="_blank"
            rel="noreferrer noopener"
          >
            <bdi dir="ltr">{request.payload.lastSourceUrl}</bdi>
          </a>
        </dd>
      </dl>
      <div className="flex flex-col gap-2">
        <h2 className="text-h2 font-semibold text-start">{w.runs}</h2>
        <div className="overflow-x-auto rounded-md border border-line bg-white">
          <table className="w-full text-start text-label">
            <thead>
              <tr className="border-b border-line">
                <th scope="col" className="p-3 text-start">
                  {w.colRun}
                </th>
                <th scope="col" className="p-3 text-start">
                  {w.colStarted}
                </th>
                <th scope="col" className="p-3 text-start">
                  {w.colPages}
                </th>
                <th scope="col" className="p-3 text-start">
                  {w.colFound}
                </th>
              </tr>
            </thead>
            <tbody>
              {request.runs.map((run) => (
                <tr key={run.id} className="border-b border-line last:border-0">
                  <td className="p-3">
                    <Link className={textLink} href={`/${locale}/admin/crawl-runs/${run.id}`}>
                      <bdi dir="ltr">{run.id}</bdi>
                    </Link>
                  </td>
                  <td className="p-3">{formatDate(run.startedAt, locale, WHEN)}</td>
                  <td className="p-3">{run.pagesFetched}</td>
                  <td className="p-3">{run.candidatesFound}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {open && (
        <div className="grid gap-4 md:grid-cols-2">
          <form
            action={approveWithdrawalAction.bind(null, locale, request.id)}
            className="flex flex-col gap-3 rounded-md border border-line bg-white p-4"
          >
            <h2 className="text-h2 font-semibold text-start">{w.approveHeading}</h2>
            <p className="text-start text-label text-platinum-deep">{w.approveHint}</p>
            <button type="submit" className={`${primaryButton} self-start`}>
              {w.approve}
            </button>
          </form>
          <form
            action={rejectWithdrawalAction.bind(null, locale, request.id)}
            className="flex flex-col gap-3 rounded-md border border-line bg-white p-4"
          >
            <h2 className="text-h2 font-semibold text-start">{w.rejectHeading}</h2>
            <p className="text-start text-label text-platinum-deep">{w.rejectHint}</p>
            <label className="flex flex-col gap-1 text-label font-medium">
              {w.reasonLabel}
              <textarea name="reason" required rows={2} maxLength={2000} className={inputStyle} />
            </label>
            <button type="submit" className={`${secondaryButton} self-start`}>
              {w.reject}
            </button>
          </form>
        </div>
      )}
    </section>
  );
}
