import Link from "next/link";
import { notFound } from "next/navigation";
import type { PendingRequestDetail } from "@sift/db";
import {
  CARD_NETWORKS,
  CARD_REWARD_TYPES,
  EXTRACTED_SCALAR_FIELDS,
  draftValueText,
  undecidedKeys,
  type ExtractedScalarField,
  type ReviewKey,
} from "@sift/schema";
import { requireAdminPage } from "@/lib/admin/access";
import { findPendingRequest } from "@/lib/admin/requests";
import { fieldLabel } from "@/lib/admin/field-label";
import { formatDate, formatNumber } from "@/lib/format";
import { getMessages, isLocale, type Locale } from "@/lib/i18n";
import { inputStyle, primaryButton, secondaryButton, textLink } from "@/components/auth/styles";
import { rejectRequestAction, saveReviewAction } from "../actions";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const WHEN = {
  day: "numeric",
  month: "long",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
} as const;
const DECISIONS = ["accept", "edit", "reject"] as const;
/** Fields whose edit is a choice, not free text. */
const CHOICES: Partial<Record<ExtractedScalarField, readonly string[]>> = {
  network: CARD_NETWORKS,
  rewardType: CARD_REWARD_TYPES,
  shariaCompliant: ["true", "false"],
};
const LONG = new Set<ExtractedScalarField>([
  "feeWaiverCondition",
  "eligibility",
  "benefitsDescription",
  "rewardConditions",
]);

function WithdrawalDetails({
  request,
  locale,
}: {
  request: Extract<PendingRequestDetail, { kind: "withdrawal" }>;
  locale: Locale;
}) {
  const copy = getMessages(locale).admin.requests;
  const labels = copy.withdrawal;
  const name = request.card?.translations.find((text) => text.locale === locale)?.name;
  const { consecutiveAbsences, lastSeenAt } = request.payload;
  const crawl = request.crawlRun;
  return (
    <section aria-labelledby="withdrawal-heading" className="flex flex-col gap-4">
      <Link className={`${textLink} self-start`} href={`/${locale}/admin/requests`}>
        {copy.review.back}
      </Link>
      <h1 id="withdrawal-heading" className="text-title font-bold">
        {labels.title}
      </h1>
      {request.status === "pending" && (
        <span className="self-start rounded-sm border border-line px-2 py-1 text-label">
          {copy.status.pending}
        </span>
      )}
      {name && (
        <p className="font-semibold">
          <bdi>{name}</bdi>
        </p>
      )}
      <p>{labels.evidence}</p>
      <dl className="grid gap-x-6 gap-y-2 rounded-md border border-line bg-white p-4 sm:grid-cols-[auto_1fr]">
        <dt className="text-platinum-deep">{copy.review.bank}</dt>
        <dd>{locale === "ar" ? request.bank.nameAr : request.bank.nameEn}</dd>
        <dt className="text-platinum-deep">{labels.absences}</dt>
        <dd>{formatNumber(consecutiveAbsences, locale)}</dd>
        <dt className="text-platinum-deep">{labels.lastSeen}</dt>
        <dd>
          {lastSeenAt ? (
            <time dateTime={lastSeenAt}>{formatDate(lastSeenAt, locale, WHEN)}</time>
          ) : (
            labels.unknown
          )}
        </dd>
        <dt className="text-platinum-deep">{labels.requestedAt}</dt>
        <dd>
          <time dateTime={request.createdAt.toISOString()}>
            {formatDate(request.createdAt, locale, WHEN)}
          </time>
        </dd>
        <dt className="text-platinum-deep">{copy.review.source}</dt>
        <dd className="min-w-0 wrap-anywhere">
          <bdi dir="ltr">{request.source.url}</bdi>
        </dd>
        <dt className="text-platinum-deep">{copy.review.run}</dt>
        <dd>
          {crawl ? (
            <Link
              className={textLink}
              href={`/${locale}/admin/crawl-runs/${encodeURIComponent(crawl.id)}`}
            >
              <bdi dir="ltr">{crawl.id}</bdi> · {formatDate(crawl.startedAt, locale, WHEN)}
            </Link>
          ) : (
            copy.noRun
          )}
        </dd>
      </dl>
    </section>
  );
}

/**
 * One pending request, field by field (S-30), beside the page it came from. A failed extraction
 * (S-32) shows why it failed and goes straight to the pre-filled card form.
 */
export default async function ReviewRequestPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; requestId: string }>;
  searchParams: Promise<{ saved?: string; error?: string }>;
}) {
  const { locale, requestId } = await params;
  if (!isLocale(locale)) notFound();
  await requireAdminPage(locale);
  const request = await findPendingRequest(requestId);
  if (!request) notFound();
  if (request.kind === "withdrawal") return <WithdrawalDetails request={request} locale={locale} />;
  const messages = getMessages(locale);
  const copy = messages.admin.requests;
  const r = copy.review;
  const query = await searchParams;
  const open = request.status === "pending" || request.status === "failed_validation";
  const { payload } = request;
  const draft = payload.draft;
  const review = payload.review ?? {};
  const keys: ReviewKey[] = draft
    ? [...EXTRACTED_SCALAR_FIELDS, ...draft.rewardTiers.map((_, i) => `rewardTiers.${i}` as const)]
    : [];
  const decided = draft ? keys.length - undecidedKeys(draft, review).length : 0;
  const error =
    query.error === "reason"
      ? r.errorReason
      : query.error === "closed"
        ? r.errorClosed
        : query.error === "invalid"
          ? r.errorInvalid
          : null;
  const textDir = payload.language === "ar" ? "rtl" : "ltr";

  const shown = (key: ExtractedScalarField): string => {
    if (!draft) return "";
    const value = draftValueText(draft, key);
    if (value === "") return r.notStated;
    if (key === "shariaCompliant") return value === "true" ? r.yes : r.no;
    if (key === "rewardType")
      return (
        messages.rewardTiers.reward[value as keyof typeof messages.rewardTiers.reward] ?? value
      );
    if (key === "network")
      return (
        messages.admin.cards.form.networks[
          value as keyof typeof messages.admin.cards.form.networks
        ] ?? value
      );
    return value;
  };
  const choiceLabel = (key: ExtractedScalarField, value: string) =>
    key === "shariaCompliant"
      ? value === "true"
        ? r.yes
        : r.no
      : key === "rewardType"
        ? messages.rewardTiers.reward[value as keyof typeof messages.rewardTiers.reward]
        : messages.admin.cards.form.networks[
            value as keyof typeof messages.admin.cards.form.networks
          ];

  return (
    <section aria-labelledby="review-heading" className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link className={`${textLink} self-start`} href={`/${locale}/admin/requests`}>
          {r.back}
        </Link>
        <h1 id="review-heading" className="text-title font-bold text-start">
          {r.title}
        </h1>
        <span className="self-start rounded-sm border border-line px-2 py-1 text-label">
          {copy.status[request.status as keyof typeof copy.status] ?? request.status}
        </span>
        {open && request.kind === "field_change" && <p>{r.fieldChangePending}</p>}
      </div>
      {query.saved && (
        <p role="status" className="rounded-md border border-line bg-white p-4 text-start">
          {r.saved}
        </p>
      )}
      {error && (
        <p
          role="alert"
          className="rounded-md border border-graphite bg-white p-4 text-start font-medium"
        >
          {error}
        </p>
      )}

      <dl className="grid gap-x-6 gap-y-2 rounded-md border border-line bg-white p-4 sm:grid-cols-[auto_1fr]">
        <dt className="text-platinum-deep">{r.bank}</dt>
        <dd>{locale === "ar" ? request.bank.nameAr : request.bank.nameEn}</dd>
        <dt className="text-platinum-deep">{r.source}</dt>
        <dd className="min-w-0 break-all">
          <a
            className={textLink}
            href={request.source.url}
            target="_blank"
            rel="noreferrer noopener"
          >
            <bdi dir="ltr">{request.source.url}</bdi>
          </a>
        </dd>
        <dt className="text-platinum-deep">{r.extractedAt}</dt>
        <dd>{formatDate(payload.extractedAt, locale, WHEN)}</dd>
        <dt className="text-platinum-deep">{r.run}</dt>
        <dd>
          {request.crawlRun ? (
            <>
              <bdi dir="ltr">{request.crawlRun.id}</bdi> ·{" "}
              {formatDate(request.crawlRun.startedAt, locale, WHEN)}
            </>
          ) : (
            copy.noRun
          )}
        </dd>
        <dt className="text-platinum-deep">{r.extractor}</dt>
        <dd>
          <bdi dir="ltr">{payload.extractor}</bdi>
        </dd>
        <dt className="text-platinum-deep">{r.language}</dt>
        <dd>{r.languages[payload.language]}</dd>
      </dl>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="flex flex-col gap-4">
          {draft ? (
            <form
              action={saveReviewAction.bind(null, locale, request.id)}
              className="flex flex-col gap-4"
            >
              <div className="flex flex-col gap-1">
                <h2 className="text-h2 font-semibold text-start">{r.fieldsHeading}</h2>
                <p className="text-start text-label text-platinum-deep">{r.fieldsHint}</p>
                <p className="text-start text-label font-medium" aria-live="polite">
                  {r.progress
                    .replace("{decided}", String(decided))
                    .replace("{total}", String(keys.length))}
                </p>
              </div>
              <ol className="flex flex-col gap-3">
                {EXTRACTED_SCALAR_FIELDS.map((key) => {
                  const entry = review[key];
                  const label = fieldLabel(r.fields, key);
                  const choices = CHOICES[key];
                  const current =
                    entry?.decision === "edit" ? entry.value : draftValueText(draft, key);
                  return (
                    <li key={key} className="rounded-md border border-line bg-white p-3">
                      <fieldset className="flex flex-col gap-2" disabled={!open}>
                        <legend className="text-start font-semibold">{label}</legend>
                        <p
                          className="whitespace-pre-line text-start"
                          dir={choices ? undefined : textDir}
                        >
                          {shown(key)}
                        </p>
                        <div className="flex flex-wrap gap-4">
                          {DECISIONS.map((decision) => (
                            <label
                              key={decision}
                              className="inline-flex min-h-11 items-center gap-2"
                            >
                              <input
                                type="radio"
                                name={`decision:${key}`}
                                value={decision}
                                defaultChecked={entry?.decision === decision}
                              />
                              {r[decision]}
                            </label>
                          ))}
                        </div>
                        <label className="flex flex-col gap-1 text-label">
                          {r.editLabel.replace("{field}", label)}
                          {choices ? (
                            <select
                              name={`value:${key}`}
                              defaultValue={current}
                              className={inputStyle}
                            >
                              <option value="">{r.unknown}</option>
                              {choices.map((value) => (
                                <option key={value} value={value}>
                                  {choiceLabel(key, value)}
                                </option>
                              ))}
                            </select>
                          ) : LONG.has(key) ? (
                            <textarea
                              name={`value:${key}`}
                              defaultValue={current}
                              rows={3}
                              dir={textDir}
                              className={inputStyle}
                            />
                          ) : (
                            <input
                              name={`value:${key}`}
                              defaultValue={current}
                              dir={key === "name" ? textDir : "ltr"}
                              inputMode={
                                key === "name" || key === "bankName" ? undefined : "decimal"
                              }
                              className={inputStyle}
                            />
                          )}
                        </label>
                      </fieldset>
                    </li>
                  );
                })}
                {draft.rewardTiers.map((tier, i) => {
                  const key = `rewardTiers.${i}` as const;
                  const label = r.tier.replace("{number}", String(i + 1));
                  return (
                    <li key={key} className="rounded-md border border-line bg-white p-3">
                      <fieldset className="flex flex-col gap-2" disabled={!open}>
                        <legend className="text-start font-semibold">{label}</legend>
                        <p className="text-start">
                          {messages.rewardTiers.reward[tier.rewardType]} ·{" "}
                          {messages.rewardTiers.category[tier.spendingCategory]} ·{" "}
                          <bdi dir="ltr">
                            {tier.rate} {tier.rateUnit}
                            {tier.cap !== null
                              ? ` · cap ${tier.cap}${tier.capPeriod ? `/${tier.capPeriod}` : ""}`
                              : ""}
                            {tier.minSpend !== null ? ` · min ${tier.minSpend}` : ""}
                          </bdi>
                        </p>
                        {tier.condition && (
                          <p className="text-start text-label" dir={textDir}>
                            {tier.condition}
                          </p>
                        )}
                        <div className="flex flex-wrap gap-4">
                          {(["accept", "reject"] as const).map((decision) => (
                            <label
                              key={decision}
                              className="inline-flex min-h-11 items-center gap-2"
                            >
                              <input
                                type="radio"
                                name={`decision:${key}`}
                                value={decision}
                                defaultChecked={review[key]?.decision === decision}
                              />
                              {r[decision]}
                            </label>
                          ))}
                        </div>
                      </fieldset>
                    </li>
                  );
                })}
              </ol>
              {open && (
                <div className="flex flex-wrap gap-3">
                  <button type="submit" name="intent" value="save" className={secondaryButton}>
                    {r.saveProgress}
                  </button>
                  {request.kind === "new_card" && (
                    <button type="submit" name="intent" value="continue" className={primaryButton}>
                      {r.continue}
                    </button>
                  )}
                </div>
              )}
            </form>
          ) : (
            <div className="flex flex-col gap-3 rounded-md border border-graphite bg-white p-4">
              <h2 className="text-h2 font-semibold text-start">{r.failedHeading}</h2>
              <p className="text-start">{r.failedHint}</p>
              {request.validationErrors.length > 0 && (
                <>
                  <h3 className="text-start font-semibold">{r.errors}</h3>
                  <ul className="list-disc ps-6 text-label" dir="ltr">
                    {request.validationErrors.map((e) => (
                      <li key={e}>{e}</li>
                    ))}
                  </ul>
                </>
              )}
              <details>
                <summary className="cursor-pointer font-medium">{r.raw}</summary>
                <pre
                  className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap rounded-sm bg-mist p-3 text-label"
                  dir="ltr"
                >
                  {payload.raw}
                </pre>
              </details>
              {open && request.kind === "new_card" && (
                <Link
                  className={`${primaryButton} self-start`}
                  href={`/${locale}/admin/requests/${request.id}/approve`}
                >
                  {r.fillForm}
                </Link>
              )}
            </div>
          )}

          {open && (
            <form
              action={rejectRequestAction.bind(null, locale, request.id)}
              className="flex flex-col gap-3 rounded-md border border-line bg-white p-4"
            >
              <h2 className="text-h2 font-semibold text-start">{r.rejectHeading}</h2>
              <label className="flex flex-col gap-1 text-label font-medium">
                {r.reasonLabel}
                <textarea name="reason" required rows={2} maxLength={2000} className={inputStyle} />
              </label>
              <button type="submit" className={`${secondaryButton} self-start`}>
                {r.rejectButton}
              </button>
            </form>
          )}
        </div>

        <aside aria-labelledby="snapshot-heading" className="flex flex-col gap-2">
          <h2 id="snapshot-heading" className="text-h2 font-semibold text-start">
            {r.snapshot}
          </h2>
          <p className="text-start text-label text-platinum-deep">{r.snapshotHint}</p>
          <pre
            dir={textDir}
            className="max-h-[70vh] overflow-auto whitespace-pre-wrap rounded-md border border-line bg-white p-3 font-sans text-label lg:sticky lg:top-4"
          >
            {payload.pageText}
          </pre>
        </aside>
      </div>
    </section>
  );
}
