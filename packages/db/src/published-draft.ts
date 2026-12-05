import type { ExtractedCard, ExtractionLanguage } from "@sift/schema";
import type { Prisma } from "@prisma/client";

/** Project the published card into the extraction's language for the semantic comparison. */
export async function readPublishedDraft(
  tx: Prisma.TransactionClient,
  cardId: string,
  language: ExtractionLanguage,
): Promise<ExtractedCard> {
  const card = await tx.card.findUniqueOrThrow({
    where: { id: cardId },
    include: {
      fee: true,
      translations: { where: { locale: language } },
      rewardTiers: { include: { translations: { where: { locale: language } } } },
    },
  });
  const text = card.translations[0];
  const number = (value: Prisma.Decimal | null | undefined) => value?.toNumber() ?? null;
  return {
    language,
    isCardPage: true,
    bankName: null,
    name: text?.name ?? null,
    network: card.network,
    rewardType: card.rewardType,
    shariaCompliant: card.shariaCompliant,
    minMonthlyIncome: number(card.minMonthlyIncome),
    fees: {
      annualFee: number(card.fee?.annualFee),
      issuanceFee: number(card.fee?.issuanceFee),
      supplementaryCardFee: number(card.fee?.supplementaryCardFee),
      fxMarkupPct: number(card.fee?.fxMarkupPct),
      cashAdvanceFee: number(card.fee?.cashAdvanceFee),
      latePaymentFee: number(card.fee?.latePaymentFee),
    },
    feeWaiverCondition: text?.feeWaiverCondition ?? null,
    eligibility: text?.eligibility ?? null,
    benefitsDescription: text?.benefitsDescription ?? null,
    rewardConditions: text?.rewardConditions ?? null,
    rewardTiers: card.rewardTiers.map((tier) => ({
      spendingCategory: tier.spendingCategory,
      rewardType: tier.rewardType,
      rate: tier.rate.toNumber(),
      rateUnit: tier.rateUnit,
      cap: number(tier.cap),
      capPeriod: tier.capPeriod,
      minSpend: number(tier.minSpend),
      condition: tier.translations[0]?.condition ?? null,
    })),
  };
}
