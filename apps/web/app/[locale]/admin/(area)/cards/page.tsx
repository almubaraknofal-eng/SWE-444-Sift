import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdminPage } from "@/lib/admin/access";
import { listCardsForAdmin } from "@/lib/admin/cards";
import { getMessages, isLocale } from "@/lib/i18n";
import { primaryButton, textLink } from "@/components/auth/styles";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Every card, in every status: drafts and archived cards are listed here, never publicly. */
export default async function AdminCardsPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ saved?: string }>;
}) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  await requireAdminPage(locale);
  const copy = getMessages(locale).admin.cards;
  const { saved } = await searchParams;
  const cards = await listCardsForAdmin(locale);

  return (
    <section aria-labelledby="cards-heading" className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-2">
          <h1 id="cards-heading" className="text-title font-bold text-start">
            {copy.heading}
          </h1>
          <p className="max-w-2xl text-start text-platinum-deep">{copy.description}</p>
        </div>
        <Link className={primaryButton} href={`/${locale}/admin/cards/new`}>
          {copy.newCard}
        </Link>
      </div>
      {saved && (
        <p role="status" className="rounded-md border border-line bg-white p-4 text-start">
          {copy.saved}
        </p>
      )}
      {cards.length === 0 ? (
        <p className="rounded-md border border-line bg-white p-6 text-start">{copy.empty}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {cards.map((card) => (
            <li
              key={card.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-line bg-white p-4"
            >
              <div className="flex min-w-0 flex-col gap-1">
                <p className="text-start font-semibold">
                  {card.name ?? <span className="text-platinum-deep">{copy.untitled}</span>}
                </p>
                <p className="text-start text-label text-platinum-deep">{card.bankName}</p>
              </div>
              <div className="flex items-center gap-4">
                <span className="rounded-sm border border-line px-2 py-1 text-label">
                  {copy.status[card.status]}
                </span>
                <Link className={textLink} href={`/${locale}/admin/cards/${card.id}`}>
                  {copy.edit}
                </Link>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
