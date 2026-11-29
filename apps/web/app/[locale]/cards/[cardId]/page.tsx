import { notFound } from "next/navigation";
import { findPublishedCardById } from "@sift/db";
import { CardActions } from "@/components/CardActions";
import { CardDetail } from "@/components/CardDetail";
import { CompareTray } from "@/components/CompareTray";
import { getTranslator } from "@/lib/i18n";
import { isLocale } from "@/lib/locale";
import { loadSelectionState } from "@/lib/selection-state";

// Read on every request: unpublishing a card must also remove access through its direct URL.
export const dynamic = "force-dynamic";
export const dynamicParams = true;

export default async function CardDetailPage({
  params,
}: {
  params: Promise<{ locale: string; cardId: string }>;
}) {
  const { locale, cardId } = await params;
  if (!isLocale(locale)) notFound();
  const [card, selection] = await Promise.all([
    findPublishedCardById(cardId, locale),
    loadSelectionState(locale),
  ]);
  const name = card?.translations[0]?.name.trim();
  if (!card || !name) notFound();
  const t = getTranslator(locale);
  const returnTo = `/${locale}/cards/${encodeURIComponent(card.id)}`;
  return (
    <div className="flex flex-col gap-6">
      <CardActions
        locale={locale}
        t={t}
        cardId={card.id}
        cardName={name}
        returnTo={returnTo}
        selection={selection}
      />
      <CompareTray locale={locale} t={t} compared={selection.compared} returnTo={returnTo} />
      <CardDetail card={card} locale={locale} />
    </div>
  );
}
