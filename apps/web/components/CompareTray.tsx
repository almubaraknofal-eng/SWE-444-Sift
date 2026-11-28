import Link from "next/link";
import { updateComparison } from "@/app/[locale]/compare/actions";
import { COMPARE_LIMIT } from "@/lib/compare";
import type { Locale, Translator } from "@/lib/i18n";
import type { SelectedCard } from "@/lib/selection-state";
import { actionButton, activeButton } from "@/components/CardActions";

type Props = {
  locale: Locale;
  t: Translator;
  compared: SelectedCard[];
  returnTo: string;
};

/**
 * The current comparison selection (SFT-35), shown on the catalogue and on card pages while at
 * least one card is selected: the cards, a remove button for each, and the way to the table.
 * Server component.
 */
export function CompareTray({ locale, t, compared, returnTo }: Props) {
  if (compared.length === 0) return null;
  const full = compared.length >= COMPARE_LIMIT;
  return (
    <section
      aria-labelledby="compare-tray-heading"
      className="flex flex-col gap-3 rounded-md border border-graphite bg-white p-4"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="compare-tray-heading" className="text-start font-semibold">
          {t("compare.trayHeading")}
        </h2>
        <p className="text-label text-platinum-deep" aria-live="polite">
          {t("compare.trayCount", { count: compared.length, limit: COMPARE_LIMIT })}
        </p>
      </div>
      <ul className="flex flex-wrap gap-2">
        {compared.map((card) => (
          <li
            key={card.id}
            className="flex items-center gap-2 rounded-md border border-line bg-mist ps-3 pe-1 py-1"
          >
            <span className="text-label">
              <bdi>{card.name}</bdi>
            </span>
            <form action={updateComparison}>
              <input type="hidden" name="locale" value={locale} />
              <input type="hidden" name="cardId" value={card.id} />
              <input type="hidden" name="intent" value="remove" />
              <input type="hidden" name="returnTo" value={returnTo} />
              <button
                type="submit"
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md text-graphite hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-graphite"
                aria-label={t("compare.removeNamed", { name: card.name })}
              >
                <span aria-hidden="true">×</span>
              </button>
            </form>
          </li>
        ))}
      </ul>
      {full && (
        <p className="text-label text-start">{t("compare.trayFull", { limit: COMPARE_LIMIT })}</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Link href={`/${locale}/compare`} className={activeButton}>
          {t("compare.open")}
        </Link>
        <form action={updateComparison}>
          <input type="hidden" name="locale" value={locale} />
          <input type="hidden" name="intent" value="clear" />
          <input type="hidden" name="returnTo" value={returnTo} />
          <button type="submit" className={actionButton}>
            {t("compare.clear")}
          </button>
        </form>
      </div>
    </section>
  );
}
