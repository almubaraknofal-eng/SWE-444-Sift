import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdminPage } from "@/lib/admin/access";
import { listBanksForAdmin } from "@/lib/admin/banks";
import { getMessages, isLocale } from "@/lib/i18n";
import { BankSummary } from "@/components/admin/BankSummary";
import { primaryButton, textLink } from "@/components/auth/styles";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export default async function AdminBanksPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  await requireAdminPage(locale);
  const copy = getMessages(locale).admin.banks;
  const banks = await listBanksForAdmin(locale);
  return (
    <section aria-labelledby="banks-heading" className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-2">
          <h1 id="banks-heading" className="text-title font-bold text-start">
            {copy.heading}
          </h1>
          <p className="max-w-2xl text-start text-platinum-deep">{copy.description}</p>
        </div>
        <Link className={primaryButton} href={`/${locale}/admin/banks/new`}>
          {copy.newBank}
        </Link>
      </div>
      {banks.length === 0 ? (
        <p className="rounded-md border border-line bg-white p-6 text-start">{copy.empty}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {banks.map((bank) => (
            <li
              key={bank.id}
              className="flex flex-col gap-4 rounded-md border border-line bg-white p-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-start font-semibold">{bank.name}</h2>
                <Link className={textLink} href={`/${locale}/admin/banks/${bank.id}`}>
                  {copy.view}
                </Link>
              </div>
              <BankSummary bank={bank} locale={locale} copy={copy} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
