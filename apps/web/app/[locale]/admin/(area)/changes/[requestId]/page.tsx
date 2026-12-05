import Link from "next/link";
import { notFound } from "next/navigation";
import { changeDecisionsSchema, normalizeSourceUrl } from "@sift/schema";
import { requireAdminPage } from "@/lib/admin/access";
import { loadChangeReview } from "@/lib/admin/change-review";
import { getMessages, isLocale } from "@/lib/i18n";
import { ChangeReview } from "@/components/admin/ChangeReview";
import { textLink } from "@/components/auth/styles";
import { changeAction } from "../actions";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export default async function ChangePage({
  params,
}: {
  params: Promise<{ locale: string; requestId: string }>;
}) {
  const { locale, requestId } = await params;
  if (!isLocale(locale)) notFound();
  await requireAdminPage(locale);
  const data = await loadChangeReview(requestId);
  if (!data) notFound();
  const copy = getMessages(locale).admin.changeReview;
  const reviewCopy = getMessages(locale).admin.requests.review;
  const draft = changeDecisionsSchema.safeParse(data.request.reviewDraft);
  const initial = draft.success
    ? Object.fromEntries(
        Object.entries(draft.data).filter(([key]) => data.fields.some((f) => f.key === key)),
      )
    : {};
  const source = normalizeSourceUrl(data.request.source.url);
  return (
    <section className="flex min-w-0 flex-col gap-5">
      <Link href={`/${locale}/admin/changes`} className={textLink}>
        {copy.back}
      </Link>
      <h1 className="text-title font-bold">{copy.heading}</h1>
      <p className="font-semibold">
        {data.card?.translations.find((t) => t.locale === locale)?.name ?? requestId}
      </p>
      <p>{locale === "ar" ? data.request.bank.nameAr : data.request.bank.nameEn}</p>
      {source && (
        <a
          className={`${textLink} break-all`}
          href={source}
          target="_blank"
          rel="noopener noreferrer"
          referrerPolicy="no-referrer"
        >
          <bdi>{source}</bdi>
        </a>
      )}
      {data.card && (
        <Link href={`/${locale}/cards/${data.card.id}`} className={textLink}>
          {copy.publicCard}
        </Link>
      )}
      {data.request.status !== "pending" ? (
        <p role="status">
          {data.request.status === "approved" ? copy.results.applied : copy.results.rejected}
        </p>
      ) : !data.valid ? (
        <p role="alert">{copy.results.invalid}</p>
      ) : !data.fields.length ? (
        <p role="status">{copy.suppressed}</p>
      ) : data.stale ? (
        <p role="alert">{copy.results.conflict}</p>
      ) : (
        <ChangeReview
          fields={data.fields}
          initial={initial}
          version={data.request.reviewVersion}
          token={data.token}
          copy={copy}
          reviewCopy={reviewCopy}
          tierCopy={getMessages(locale).rewardTiers}
          action={changeAction.bind(null, locale, requestId)}
        />
      )}
    </section>
  );
}
