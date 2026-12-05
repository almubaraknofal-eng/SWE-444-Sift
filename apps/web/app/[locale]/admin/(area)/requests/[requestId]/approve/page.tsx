import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdminPage } from "@/lib/admin/access";
import { listBanksForCardForm } from "@/lib/admin/cards";
import { cardFormForRequest, findPendingRequest } from "@/lib/admin/requests";
import { getMessages, isLocale } from "@/lib/i18n";
import { CardForm } from "@/components/admin/CardForm";
import { textLink } from "@/components/auth/styles";
import { approveRequestAction } from "../../actions";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Finish and approve a request (S-31): the usual card form, pre-filled from the field review or,
 * for a failed extraction, from whatever could be read (S-32). The page text stays beside it.
 */
export default async function ApproveRequestPage({
  params,
}: {
  params: Promise<{ locale: string; requestId: string }>;
}) {
  const { locale, requestId } = await params;
  if (!isLocale(locale)) notFound();
  await requireAdminPage(locale);
  const request = await findPendingRequest(requestId);
  if (
    !request ||
    request.kind !== "new_card" ||
    (request.status !== "pending" && request.status !== "failed_validation")
  )
    notFound();
  const messages = getMessages(locale);
  const copy = messages.admin.requests;
  const banks = await listBanksForCardForm();
  const failed = request.payload.draft === null;
  return (
    <section aria-labelledby="card-form-heading" className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link className={`${textLink} self-start`} href={`/${locale}/admin/requests/${request.id}`}>
          {copy.approve.backToReview}
        </Link>
        <h1 id="card-form-heading" className="text-title font-bold text-start">
          {copy.approve.title}
        </h1>
        <p className="max-w-2xl text-start text-platinum-deep">
          {failed ? copy.approve.failedHint : copy.approve.hint}
        </p>
      </div>
      <div className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <CardForm
          locale={locale}
          copy={messages.admin.cards.form}
          tierCopy={messages.rewardTiers}
          banks={banks
            .filter((b) => b.id === request.bankId)
            .map((b) => ({ id: b.id, name: locale === "ar" ? b.nameAr : b.nameEn }))}
          initial={cardFormForRequest(request)}
          action={approveRequestAction.bind(null, locale, request.id)}
        />
        <aside aria-labelledby="snapshot-heading" className="flex flex-col gap-2">
          <h2 id="snapshot-heading" className="text-h2 font-semibold text-start">
            {copy.review.snapshot}
          </h2>
          <a
            className={textLink}
            href={request.source.url}
            target="_blank"
            rel="noreferrer noopener"
          >
            {copy.review.openSource}
          </a>
          <pre
            dir={request.payload.language === "ar" ? "rtl" : "ltr"}
            className="max-h-[80vh] overflow-auto whitespace-pre-wrap rounded-md border border-line bg-white p-3 font-sans text-label xl:sticky xl:top-4"
          >
            {request.payload.pageText}
          </pre>
        </aside>
      </div>
    </section>
  );
}
