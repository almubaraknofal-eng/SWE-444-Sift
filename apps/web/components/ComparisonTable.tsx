import Link from "next/link";
import type { ReactNode } from "react";
import type { PublishedCardDetailRow } from "@sift/db";
import { isOfficialSourceUrl, normalizeSourceUrl } from "@sift/schema";
import { updateComparison } from "@/app/[locale]/compare/actions";
import { Riyal } from "@/components/Riyal";
import { RewardRateValue } from "@/components/RewardRateValue";
import { cardHref } from "@/lib/catalogue";
import { alignRewardTiers, rowDiffers } from "@/lib/compare";
import { formatDate, formatNumber } from "@/lib/format";
import type { Locale, Translator } from "@/lib/i18n";
import { formatRate, summarizeRewardRate } from "@/lib/sort";

type Card = PublishedCardDetailRow;
type Tier = Card["rewardTiers"][number];

/** One cell: what to show, and a plain-text key used to decide whether the row differs. */
interface Cell {
  key: string;
  content: ReactNode;
}

interface Row {
  id: string;
  label: string;
  cells: Cell[];
}

const FEE_FIELDS = [
  "annualFee",
  "issuanceFee",
  "supplementaryCardFee",
  "fxMarkupPct",
  "cashAdvanceFee",
  "latePaymentFee",
] as const;

const NOT_PUBLISHED = "∅";

const amount = (value: { toString(): string } | null | undefined) =>
  value === null || value === undefined ? null : Number(value.toString());

/**
 * Build the table's rows. Every row is one attribute across all selected cards, in the same
 * order as the detail page. A value the bank has not published says so in words, never blank.
 * Reward tiers get one row per tier number, so tier 1 is compared with tier 1, and so on.
 */
export function buildComparisonRows(cards: Card[], t: Translator, locale: Locale): Row[] {
  const unpublished = t("catalogue.notPublished");
  const notPublished: Cell = { key: NOT_PUBLISHED, content: unpublished };
  const prose = (value: string | null | undefined): Cell =>
    value?.trim()
      ? { key: value.trim(), content: <span className="whitespace-pre-line">{value}</span> }
      : notPublished;
  const riyal = (value: number | null): Cell =>
    value === null
      ? notPublished
      : { key: String(value), content: <Riyal value={value} locale={locale} /> };

  const rows: Row[] = [
    {
      id: "bank",
      label: t("compare.row.bank"),
      cells: cards.map((card) => {
        const name = locale === "ar" ? card.bank.nameAr : card.bank.nameEn;
        return { key: name, content: name };
      }),
    },
    {
      id: "rewardType",
      label: t("compare.row.rewardType"),
      cells: cards.map((card) => ({
        key: card.rewardType,
        content: t(`catalogue.rewardType.${card.rewardType}`),
      })),
    },
    {
      id: "rewardRate",
      label: t("compare.row.rewardRate"),
      cells: cards.map((card) => {
        const summary = summarizeRewardRate(
          card.rewardTiers.map((tier) => ({
            spendingCategory: tier.spendingCategory,
            rate: Number(tier.rate.toString()),
            rateUnit: tier.rateUnit,
            minSpend: amount(tier.minSpend),
          })),
        );
        return summary === null
          ? notPublished
          : {
              key: `${summary.unit}:${summary.max}:${summary.base}`,
              content: <RewardRateValue t={t} locale={locale} rate={summary} />,
            };
      }),
    },
    ...FEE_FIELDS.map((field): Row => ({
      id: field,
      label: t(`cardDetail.fee.${field}`),
      cells: cards.map((card) => {
        const value = amount(card.fee?.[field]);
        if (value === null) return notPublished;
        if (field !== "fxMarkupPct") return riyal(value);
        return {
          key: String(value),
          content: (
            <bdi className="whitespace-nowrap">
              {t("catalogue.rate.percent", {
                rate: formatNumber(value, locale, { maximumFractionDigits: 3 }),
              })}
            </bdi>
          ),
        };
      }),
    })),
    {
      id: "waiver",
      label: t("cardDetail.fee.waiverCondition"),
      cells: cards.map((card) => prose(card.translations[0]?.feeWaiverCondition)),
    },
    {
      id: "minIncome",
      label: t("compare.row.minIncome"),
      cells: cards.map((card) => riyal(amount(card.minMonthlyIncome))),
    },
    {
      id: "sharia",
      label: t("compare.row.sharia"),
      cells: cards.map((card) =>
        card.shariaCompliant === null
          ? notPublished
          : {
              key: String(card.shariaCompliant),
              content: card.shariaCompliant ? t("compare.shariaYes") : t("compare.shariaNo"),
            },
      ),
    },
  ];

  // One row per spending category (and spend level within it), so like is compared with like.
  for (const aligned of alignRewardTiers(cards.map((card) => card.rewardTiers))) {
    const category = t(`rewardTiers.category.${aligned.category as Tier["spendingCategory"]}`);
    rows.push({
      id: `tier-${aligned.category}-${aligned.level}`,
      label:
        aligned.levels > 1
          ? t("compare.row.tierLevel", { category, number: aligned.level })
          : t("compare.row.tier", { category }),
      cells: aligned.tiers.map((tier) => (tier ? tierCell(tier, t, locale) : notPublished)),
    });
  }

  rows.push(
    {
      id: "eligibility",
      label: t("compare.row.eligibility"),
      cells: cards.map((card) => prose(card.translations[0]?.eligibility)),
    },
    {
      id: "source",
      label: t("compare.row.source"),
      cells: cards.map((card) => {
        const url = normalizeSourceUrl(card.source.url);
        const official =
          url &&
          isOfficialSourceUrl(
            url,
            card.bank.entryUrls.map((entry) => entry.url),
          );
        return official
          ? {
              key: url,
              content: (
                <a href={url} className="underline underline-offset-4">
                  {t("compare.sourceLink")}
                </a>
              ),
            }
          : { key: NOT_PUBLISHED, content: t("provenance.sourceUnavailable") };
      }),
    },
    {
      id: "verified",
      label: t("compare.row.verified"),
      cells: cards.map((card) => {
        const date = card.verifiedAt;
        if (date === null || !Number.isFinite(date.getTime())) {
          return { key: NOT_PUBLISHED, content: t("provenance.dateUnavailable") };
        }
        const text = formatDate(date, locale);
        return { key: text, content: <time dateTime={date.toISOString()}>{text}</time> };
      }),
    },
  );
  return rows;
}

/**
 * One reward tier as a compact block: type and category, rate, minimum spend, cap, condition.
 * Everything uses the full text colour: muted grey fails WCAG AA contrast on a shaded
 * "Differs" row.
 */
function tierCell(tier: Tier, t: Translator, locale: Locale): Cell {
  const unpublished = t("catalogue.notPublished");
  const rate = Number(tier.rate.toString());
  const minSpend = amount(tier.minSpend);
  const cap = amount(tier.cap);
  const condition = tier.translations[0]?.condition.trim() ?? "";
  const key = JSON.stringify([
    tier.rewardType,
    tier.spendingCategory,
    tier.rateUnit,
    rate,
    minSpend,
    cap,
    tier.capPeriod,
    condition,
  ]);
  return {
    key,
    content: (
      <dl className="flex flex-col gap-1">
        <div>
          <dt className="sr-only">{t("rewardTiers.type")}</dt>
          <dd className="font-semibold">
            {t(`rewardTiers.reward.${tier.rewardType}`)} ·{" "}
            {t(`rewardTiers.category.${tier.spendingCategory}`)}
          </dd>
        </div>
        <div>
          <dt className="sr-only">{t("rewardTiers.rate")}</dt>
          <dd>
            <bdi className="whitespace-nowrap">{formatRate(t, locale, tier.rateUnit, rate)}</bdi>
          </dd>
        </div>
        <div className="flex flex-wrap gap-x-1">
          <dt>{t("compare.tierMinSpend")}:</dt>
          <dd>{minSpend === null ? unpublished : <Riyal value={minSpend} locale={locale} />}</dd>
        </div>
        <div className="flex flex-wrap gap-x-1">
          <dt>{t("compare.tierCap")}:</dt>
          <dd>
            {cap === null ? (
              unpublished
            ) : tier.rewardType === "cashback" ? (
              <Riyal value={cap} locale={locale} />
            ) : (
              <bdi className="whitespace-nowrap">
                {t(`rewardTiers.capUnit.${tier.rewardType}`, {
                  amount: formatNumber(cap, locale, { maximumFractionDigits: 2 }),
                })}
              </bdi>
            )}
            {cap !== null && tier.capPeriod !== null && (
              <> · {t(`rewardTiers.period.${tier.capPeriod}`)}</>
            )}
          </dd>
        </div>
        {condition && (
          <div>
            <dt className="sr-only">{t("rewardTiers.condition")}</dt>
            <dd className="whitespace-pre-line">{condition}</dd>
          </div>
        )}
      </dl>
    ),
  };
}

type Props = {
  locale: Locale;
  t: Translator;
  cards: Card[];
};

/**
 * The comparison table (SFT-36, SFT-37). Cards are columns, attributes are rows, so each row reads
 * across the same detail. Rows where the cards differ are shaded AND labelled "Differs" (colour
 * never carries the meaning alone). The attribute column is sticky while the card columns scroll
 * sideways on a phone; `start-0` keeps it on the right in Arabic, where the table runs right to
 * left because it inherits the page direction. Server component.
 */
export function ComparisonTable({ locale, t, cards }: Props) {
  const rows = buildComparisonRows(cards, t, locale);
  const returnTo = `/${locale}/compare`;
  return (
    <div className="flex flex-col gap-2">
      <p className="text-label text-start text-platinum-deep sm:hidden">
        {t("compare.scrollHint")}
      </p>
      {/* Focusable so keyboard users can scroll it; labelled so screen readers announce it.
          `relative` keeps the visually hidden labels inside it, so the page never scrolls sideways. */}
      <div
        role="region"
        aria-labelledby="compare-caption"
        tabIndex={0}
        className="relative overflow-x-auto rounded-md border border-line bg-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-graphite"
      >
        <table className="w-full border-collapse text-start text-label">
          <caption id="compare-caption" className="sr-only">
            {t("compare.caption")}
          </caption>
          <thead>
            <tr className="border-b border-line align-bottom">
              <th
                scope="col"
                className="sticky start-0 z-10 w-36 min-w-36 border-e border-line bg-white p-3 text-start font-semibold text-platinum-deep sm:w-52 sm:min-w-52"
              >
                {t("compare.attribute")}
              </th>
              {cards.map((card) => {
                const name = card.translations[0]?.name ?? "";
                return (
                  <th
                    key={card.id}
                    scope="col"
                    className="min-w-56 p-3 text-start align-bottom font-semibold"
                  >
                    <div className="flex flex-col items-start gap-2">
                      <Link
                        href={cardHref(locale, card.id)}
                        className="text-body underline underline-offset-4"
                      >
                        {name}
                      </Link>
                      <form action={updateComparison}>
                        <input type="hidden" name="locale" value={locale} />
                        <input type="hidden" name="cardId" value={card.id} />
                        <input type="hidden" name="intent" value="remove" />
                        <input type="hidden" name="returnTo" value={returnTo} />
                        <button
                          type="submit"
                          className="inline-flex min-h-11 items-center rounded-md border border-line bg-white ps-3 pe-3 py-1 font-normal text-graphite hover:border-platinum-deep focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-graphite"
                          aria-label={t("compare.removeNamed", { name })}
                        >
                          {t("compare.remove")}
                        </button>
                      </form>
                    </div>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const differs = rowDiffers(row.cells.map((cell) => cell.key));
              const shade = differs ? "bg-ice" : "bg-white";
              return (
                <tr key={row.id} className={`border-b border-line align-top ${shade}`}>
                  <th
                    scope="row"
                    className={`sticky start-0 z-10 w-36 min-w-36 border-e border-line p-3 text-start font-semibold sm:w-52 sm:min-w-52 ${shade}`}
                  >
                    <span className="block">{row.label}</span>
                    {differs && (
                      <span className="mt-1 inline-block rounded-sm border border-graphite ps-1.5 pe-1.5 text-label font-medium">
                        {t("compare.differs")}
                      </span>
                    )}
                  </th>
                  {row.cells.map((cell, index) => (
                    <td key={cards[index]?.id ?? index} className="min-w-56 p-3 text-start">
                      {cell.content}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
