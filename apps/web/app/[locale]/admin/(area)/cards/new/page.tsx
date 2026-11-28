import { notFound } from "next/navigation";
import { emptyCardForm } from "@sift/schema";
import { requireAdminPage } from "@/lib/admin/access";
import { listBanksForCardForm } from "@/lib/admin/cards";
import { getMessages, isLocale } from "@/lib/i18n";
import { CardForm } from "@/components/admin/CardForm";
import { saveCardAction } from "../actions";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export default async function NewCardPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  await requireAdminPage(locale);
  const messages = getMessages(locale);
  const banks = await listBanksForCardForm();
  return (
    <section aria-labelledby="card-form-heading" className="flex flex-col gap-6">
      <h1 id="card-form-heading" className="text-title font-bold text-start">
        {messages.admin.cards.form.newTitle}
      </h1>
      <CardForm
        locale={locale}
        copy={messages.admin.cards.form}
        tierCopy={messages.rewardTiers}
        banks={banks.map((b) => ({ id: b.id, name: locale === "ar" ? b.nameAr : b.nameEn }))}
        initial={emptyCardForm()}
        action={saveCardAction.bind(null, locale, null)}
      />
    </section>
  );
}
