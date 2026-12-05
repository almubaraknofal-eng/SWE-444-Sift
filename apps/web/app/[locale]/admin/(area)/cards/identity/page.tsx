import Link from "next/link";
import { notFound } from "next/navigation";
import { listCardUrlMatches } from "@sift/db";
import { primaryButton, textLink } from "@/components/auth/styles";
import { requireAdminPage } from "@/lib/admin/access";
import { getMessages, isLocale } from "@/lib/i18n";
import { confirmCardUrlMatchAction } from "./actions";

export default async function CardIdentityPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ result?: string }>;
}) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  await requireAdminPage(locale);
  const copy = getMessages(locale).admin.identity;
  const { result } = await searchParams;
  const matches = await listCardUrlMatches(locale);

  return (
    <section aria-labelledby="identity-heading" className="flex flex-col gap-4">
      <h1 id="identity-heading" className="text-title font-bold">
        {copy.heading}
      </h1>
      <p>{copy.description}</p>
      {result === "confirmed" && <p role="status">{copy.confirmed}</p>}
      {result === "unavailable" && <p role="alert">{copy.unavailable}</p>}
      {matches.length === 0 ? (
        <p>{copy.empty}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {matches.map((match) => (
            <li
              key={match.id}
              className="flex flex-col gap-2 rounded-md border border-line bg-white p-4"
            >
              <p className="font-semibold">
                <Link className={textLink} href={`/${locale}/admin/cards/${match.cardId}`}>
                  {match.card.translations[0]?.name ?? match.card.normalisedName}
                </Link>
                {" · "}
                {locale === "ar" ? match.card.bank.nameAr : match.card.bank.nameEn}
              </p>
              <dl>
                <dt>{copy.current}</dt>
                <dd className="wrap-anywhere">
                  <bdi dir="ltr">{match.previousUrl}</bdi>
                </dd>
                <dt>{copy.proposed}</dt>
                <dd className="wrap-anywhere">
                  <bdi dir="ltr">{match.proposedUrl}</bdi>
                </dd>
              </dl>
              <form action={confirmCardUrlMatchAction.bind(null, locale)}>
                <input type="hidden" name="matchId" value={match.id} />
                <button className={primaryButton} type="submit">
                  {copy.confirm}
                </button>
              </form>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
