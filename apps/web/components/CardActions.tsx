import Link from "next/link";
import { updateComparison } from "@/app/[locale]/compare/actions";
import { updateShortlist } from "@/app/[locale]/shortlist/actions";
import { authHref } from "@/lib/auth/return-to";
import { COMPARE_LIMIT } from "@/lib/compare";
import type { Locale, Translator } from "@/lib/i18n";
import type { SelectionState } from "@/lib/selection-state";

export const actionButton =
  "inline-flex min-h-11 items-center justify-center rounded-md border border-line bg-white ps-4 pe-4 py-2 text-label font-medium text-graphite hover:border-platinum-deep focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-graphite";

export const activeButton =
  "inline-flex min-h-11 items-center justify-center rounded-md border border-graphite bg-graphite ps-4 pe-4 py-2 text-label font-medium text-white hover:bg-graphite-deep focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-graphite";

type Props = {
  locale: Locale;
  t: Translator;
  cardId: string;
  cardName: string;
  /** The page to come back to after the change. */
  returnTo: string;
  selection: SelectionState;
};

/**
 * "Add to comparison" (SFT-35) and "Save to shortlist" (SFT-42) for one card. Both are plain forms
 * posting to server actions, so they work without JavaScript and the page re-renders with the new
 * state. Server component.
 */
export function CardActions(props: Props) {
  return (
    <div className="flex flex-wrap gap-2">
      <CompareButton {...props} />
      <ShortlistButton {...props} />
    </div>
  );
}

function CompareButton({ locale, t, cardId, cardName, returnTo, selection }: Props) {
  const selected = selection.compared.some((card) => card.id === cardId);
  const full = !selected && selection.compared.length >= COMPARE_LIMIT;
  return (
    <form action={updateComparison}>
      <input type="hidden" name="locale" value={locale} />
      <input type="hidden" name="cardId" value={cardId} />
      <input type="hidden" name="returnTo" value={returnTo} />
      <input type="hidden" name="intent" value={selected ? "remove" : "add"} />
      {/* When full, the button stays focusable and still submits: the server then explains the
          limit instead of silently doing nothing (aria-disabled, not disabled). */}
      <button
        type="submit"
        className={selected ? activeButton : actionButton}
        aria-disabled={full || undefined}
        aria-label={`${selected ? t("compare.remove") : full ? t("compare.fullButton") : t("compare.add")}: ${cardName}`}
      >
        {selected ? t("compare.remove") : full ? t("compare.fullButton") : t("compare.add")}
      </button>
    </form>
  );
}

function ShortlistButton({ locale, t, cardId, cardName, returnTo, selection }: Props) {
  if (!selection.signedIn) {
    return (
      <Link
        href={authHref("login", returnTo, locale)}
        className={actionButton}
        aria-label={`${t("shortlist.signInToSave")}: ${cardName}`}
      >
        {t("shortlist.signInToSave")}
      </Link>
    );
  }
  const saved = selection.savedIds.has(cardId);
  return (
    <form action={updateShortlist}>
      <input type="hidden" name="locale" value={locale} />
      <input type="hidden" name="cardId" value={cardId} />
      <input type="hidden" name="returnTo" value={returnTo} />
      <input type="hidden" name="intent" value={saved ? "remove" : "add"} />
      <button
        type="submit"
        className={saved ? activeButton : actionButton}
        aria-label={`${saved ? t("shortlist.remove") : t("shortlist.save")}: ${cardName}`}
      >
        {saved ? t("shortlist.remove") : t("shortlist.save")}
      </button>
    </form>
  );
}
