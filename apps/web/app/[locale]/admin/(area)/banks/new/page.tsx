import { notFound } from "next/navigation";
import { requireAdminPage } from "@/lib/admin/access";
import { getMessages, isLocale } from "@/lib/i18n";
import { BankForm } from "@/components/admin/BankForm";
import { createBankAction } from "../actions";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export default async function NewBankPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  await requireAdminPage(locale);
  const copy = getMessages(locale).admin.banks.form;
  return (
    <section aria-labelledby="bank-form-heading" className="flex flex-col gap-6">
      <h1 id="bank-form-heading" className="text-title font-bold text-start">
        {copy.title}
      </h1>
      <BankForm locale={locale} copy={copy} action={createBankAction.bind(null, locale)} />
    </section>
  );
}
