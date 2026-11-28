import { notFound } from "next/navigation";
import { requireAdminPage } from "@/lib/admin/access";
import { listBanksForCardForm, loadCardForm } from "@/lib/admin/cards";
import { getMessages, isLocale } from "@/lib/i18n";
import { CardForm } from "@/components/admin/CardForm";
import { saveCardAction } from "../actions";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export default async function EditCardPage({
  params,
}: {
  params: Promise<{ locale: string; cardId: string }>;
}) {
  const { locale, cardId } = await params;
  if (!isLocale(locale)) notFound();
  await requireAdminPage(locale);
  const [card, banks] = await Promise.all([loadCardForm(cardId), listBanksForCardForm()]);
  if (!card) notFound();
  const messages = getMessages(locale);
  const copy = messages.admin.cards;
  return (
    <section aria-labelledby="card-form-heading" className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 id="card-form-heading" className="text-title font-bold text-start">
          {copy.form.editTitle}
        </h1>
        <span className="rounded-sm border border-line px-2 py-1 text-label">
          {copy.status[card.status as keyof typeof copy.status]}
        </span>
      </div>
      <CardForm
        locale={locale}
        copy={copy.form}
        tierCopy={messages.rewardTiers}
        banks={banks.map((b) => ({ id: b.id, name: locale === "ar" ? b.nameAr : b.nameEn }))}
        initial={card.input}
        action={saveCardAction.bind(null, locale, cardId)}
      />
    </section>
  );
}
