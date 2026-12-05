import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdminPage } from "@/lib/admin/access";
import { listChangeReviews } from "@/lib/admin/change-review";
import { getMessages, isLocale } from "@/lib/i18n";
import { textLink } from "@/components/auth/styles";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export default async function ChangesPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  await requireAdminPage(locale);
  const copy = getMessages(locale).admin.changeReview;
  const requests = await listChangeReviews();
  return (
    <section className="flex flex-col gap-5">
      <h1 className="text-title font-bold">{copy.heading}</h1>
      <p>{copy.description}</p>
      {requests.length === 0 ? (
        <p>{copy.empty}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {requests.map((r) => (
            <li key={r.request.id} className="rounded-md border border-line bg-white p-4">
              <Link className={textLink} href={`/${locale}/admin/changes/${r.request.id}`}>
                {r.card?.translations.find((t) => t.locale === locale)?.name ?? r.request.id}
              </Link>
              <p>{locale === "ar" ? r.request.bank.nameAr : r.request.bank.nameEn}</p>
              <bdi className="break-all">{r.request.source.url}</bdi>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
