import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdminPage } from "@/lib/admin/access";
import { getBankForAdmin } from "@/lib/admin/banks";
import { getMessages, isLocale } from "@/lib/i18n";
import { BankSummary } from "@/components/admin/BankSummary";
import { textLink } from "@/components/auth/styles";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export default async function AdminBankPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; bankId: string }>;
  searchParams: Promise<{ registered?: string }>;
}) {
  const { locale, bankId } = await params;
  if (!isLocale(locale)) notFound();
  await requireAdminPage(locale);
  const bank = await getBankForAdmin(bankId, locale);
  if (!bank) notFound();
  const copy = getMessages(locale).admin.banks;
  const { registered } = await searchParams;
  return (
    <section aria-labelledby="bank-heading" className="flex flex-col gap-5">
      {registered && (
        <p role="status" className="rounded-md border border-line bg-white p-4 text-start">
          {copy.registered}
        </p>
      )}
      <div className="flex flex-col gap-1">
        <h1 id="bank-heading" className="text-title font-bold text-start">
          {bank.name}
        </h1>
        <p className="text-start text-platinum-deep" lang={locale === "ar" ? "en" : "ar"}>
          {locale === "ar" ? bank.nameEn : bank.nameAr}
        </p>
      </div>
      <div className="rounded-md border border-line bg-white p-5">
        <BankSummary bank={bank} locale={locale} copy={copy} />
      </div>
      <Link className={textLink} href={`/${locale}/admin/banks`}>
        {copy.backToBanks}
      </Link>
    </section>
  );
}
