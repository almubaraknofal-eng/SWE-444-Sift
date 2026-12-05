import "server-only";
import { Prisma, prisma, type Locale } from "@sift/db";
import {
  canonicalCardUrl,
  isOfficialSourceUrl,
  normaliseCardName,
  normalizeSourceUrl,
  type CardFormErrors,
  type CardFormInput,
  type CardFormValues,
} from "@sift/schema";

/** Every card, in every status, for the admin list. Drafts and archived cards included. */
export async function listCardsForAdmin(locale: Locale) {
  const rows = await prisma.card.findMany({
    orderBy: [{ updatedAt: "desc" }],
    select: {
      id: true,
      status: true,
      updatedAt: true,
      bank: { select: { nameAr: true, nameEn: true } },
      translations: { where: { locale }, select: { name: true } },
    },
  });
  return rows.map((row) => ({
    id: row.id,
    status: row.status,
    updatedAt: row.updatedAt,
    name: row.translations[0]?.name ?? null,
    bankName: locale === "ar" ? row.bank.nameAr : row.bank.nameEn,
  }));
}

export type AdminCardRow = Awaited<ReturnType<typeof listCardsForAdmin>>[number];

/** Banks an administrator can attach a card to. */
export function listBanksForCardForm() {
  return prisma.bank.findMany({
    orderBy: { nameEn: "asc" },
    select: { id: true, nameAr: true, nameEn: true },
  });
}

const amount = (value: Prisma.Decimal | null | undefined) =>
  value === null || value === undefined ? "" : value.toString();

/** Load a card into the form's shape (every value a string, as the form shows it). */
export async function loadCardForm(
  cardId: string,
): Promise<{ input: CardFormInput; status: string } | null> {
  const card = await prisma.card.findUnique({
    where: { id: cardId },
    include: {
      source: { select: { url: true } },
      fee: true,
      translations: true,
      rewardTiers: { orderBy: { sortOrder: "asc" }, include: { translations: true } },
    },
  });
  if (!card) return null;
  const text = (locale: Locale) => {
    const row = card.translations.find((t) => t.locale === locale);
    return {
      name: row?.name ?? "",
      benefitsDescription: row?.benefitsDescription ?? "",
      rewardConditions: row?.rewardConditions ?? "",
      eligibility: row?.eligibility ?? "",
      feeWaiverCondition: row?.feeWaiverCondition ?? "",
    };
  };
  return {
    status: card.status,
    input: {
      bankId: card.bankId,
      sourceUrl: card.source.url,
      rewardType: card.rewardType,
      network: card.network ?? "",
      shariaCompliant:
        card.shariaCompliant === null ? "unknown" : card.shariaCompliant ? "yes" : "no",
      minMonthlyIncome: amount(card.minMonthlyIncome),
      fees: {
        annualFee: amount(card.fee?.annualFee),
        issuanceFee: amount(card.fee?.issuanceFee),
        supplementaryCardFee: amount(card.fee?.supplementaryCardFee),
        fxMarkupPct: amount(card.fee?.fxMarkupPct),
        cashAdvanceFee: amount(card.fee?.cashAdvanceFee),
        latePaymentFee: amount(card.fee?.latePaymentFee),
      },
      text: { ar: text("ar"), en: text("en") },
      tiers: card.rewardTiers.map((tier) => ({
        rewardType: tier.rewardType,
        spendingCategory: tier.spendingCategory,
        rate: tier.rate.toString(),
        rateUnit: tier.rateUnit,
        cap: amount(tier.cap),
        capPeriod: tier.capPeriod ?? "",
        minSpend: amount(tier.minSpend),
        condition: {
          ar: tier.translations.find((t) => t.locale === "ar")?.condition ?? "",
          en: tier.translations.find((t) => t.locale === "en")?.condition ?? "",
        },
      })),
    },
  };
}

export interface SaveCardOptions {
  /** A new card from a pending request keeps the request's own source row (S-31). */
  sourceId?: string;
  /** Runs inside the card's transaction, so the card and e.g. an approval commit together. */
  onSaved?: (tx: Prisma.TransactionClient, cardId: string, now: Date) => Promise<void>;
}

export type SaveCardResult =
  { ok: true; cardId: string } | { ok: false; errors: CardFormErrors; formError?: "unavailable" };

/**
 * Create or update a card from validated form values, in one transaction. With `publish`, the
 * card also goes live: that is refused unless its source link is on one of the bank's
 * registered official sites (the database enforces the same rule; see SCHEMA.md, SFT-21).
 */
export async function saveCard(
  cardId: string | null,
  values: CardFormValues,
  publish: boolean,
  options: SaveCardOptions = {},
): Promise<SaveCardResult> {
  const sourceUrl = normalizeSourceUrl(values.sourceUrl);
  if (!sourceUrl) return { ok: false, errors: { sourceUrl: "invalidUrl" } };
  const canonicalUrl = canonicalCardUrl(new URL(sourceUrl));

  const bank = await prisma.bank.findUnique({
    where: { id: values.bankId },
    select: { id: true, entryUrls: { select: { url: true } } },
  });
  if (!bank) return { ok: false, errors: { bankId: "invalidChoice" } };
  if (
    publish &&
    !isOfficialSourceUrl(
      sourceUrl,
      bank.entryUrls.map((e) => e.url),
    )
  )
    return { ok: false, errors: { sourceUrl: "notOfficialSource" } };

  const now = new Date();
  const cardData = {
    bankId: bank.id,
    normalisedName: normaliseCardName(values.text.en.name),
    rewardType: values.rewardType,
    network: values.network,
    shariaCompliant: values.shariaCompliant,
    minMonthlyIncome: values.minMonthlyIncome,
    ...(publish
      ? { status: "published" as const, publishedAt: now, verifiedAt: now, archivedAt: null }
      : {}),
  };

  try {
    const id = await prisma.$transaction(async (tx) => {
      let id = cardId;
      if (id) {
        const existing = await tx.card.findUnique({
          where: { id },
          select: { bankId: true, sourceId: true, source: { select: { url: true } } },
        });
        if (!existing) throw new Error("Card not found");
        await tx.source.update({
          where: { id: existing.sourceId },
          data: { bankId: bank.id, url: sourceUrl, sourceType: sourceTypeOf(sourceUrl) },
        });
        await tx.card.update({
          where: { id },
          data: {
            ...cardData,
            ...(existing.bankId !== bank.id || existing.source.url !== sourceUrl
              ? { canonicalUrl }
              : {}),
          },
        });
      } else {
        const sourceId =
          options.sourceId ??
          (
            await tx.source.create({
              data: {
                bankId: bank.id,
                url: sourceUrl,
                sourceType: sourceTypeOf(sourceUrl),
                fetchedAt: now,
              },
            })
          ).id;
        const created = await tx.card.create({
          data: { ...cardData, canonicalUrl, sourceId, status: publish ? "published" : "draft" },
        });
        id = created.id;
      }

      await tx.fee.upsert({
        where: { cardId: id },
        create: { cardId: id, ...values.fees },
        update: values.fees,
      });
      for (const locale of ["ar", "en"] as const) {
        const text = values.text[locale];
        await tx.cardTranslation.upsert({
          where: { cardId_locale: { cardId: id, locale } },
          create: { cardId: id, locale, ...text },
          update: text,
        });
      }
      // Tiers are replaced as a whole, so their order is exactly the order in the form.
      await tx.rewardTier.deleteMany({ where: { cardId: id } });
      for (const [sortOrder, tier] of values.tiers.entries()) {
        await tx.rewardTier.create({
          data: {
            cardId: id,
            sortOrder,
            rewardType: tier.rewardType,
            spendingCategory: tier.spendingCategory,
            rate: tier.rate,
            rateUnit: tier.rateUnit,
            cap: tier.cap,
            capPeriod: tier.capPeriod,
            minSpend: tier.minSpend,
            translations: {
              create: [
                { locale: "ar", condition: tier.condition.ar },
                { locale: "en", condition: tier.condition.en },
              ],
            },
          },
        });
      }
      await options.onSaved?.(tx, id, now);
      return id;
    });
    return { ok: true, cardId: id };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")
      return { ok: false, errors: { sourceUrl: "duplicateCard" } };
    // The database's own publication check (published_card_provenance) refused it.
    if (String(error).includes("published_card_provenance"))
      return { ok: false, errors: { sourceUrl: "notOfficialSource" } };
    throw error;
  }
}

function sourceTypeOf(url: string): "html" | "pdf" {
  return new URL(url).pathname.toLowerCase().endsWith(".pdf") ? "pdf" : "html";
}

export type CardStatusChange = "publish" | "archive" | "restore";
export type CardStatusResult =
  { ok: true } | { ok: false; error: "notFound" | "notOfficialSource" };

/**
 * Publish, archive or restore one card (SFT-46).
 * - publish: draft or archived → published, and stamps the verification date. Refused unless
 *   the card's source link is on one of the bank's registered official sites.
 * - archive: published → archived. Archived cards vanish from every public view and search,
 *   because every public query reads `status = published` only.
 * - restore: archived → draft. It stays hidden until an administrator publishes it again.
 */
export async function changeCardStatus(
  cardId: string,
  change: CardStatusChange,
): Promise<CardStatusResult> {
  const card = await prisma.card.findUnique({
    where: { id: cardId },
    select: {
      status: true,
      source: { select: { url: true } },
      bank: { select: { entryUrls: { select: { url: true } } } },
    },
  });
  if (!card) return { ok: false, error: "notFound" };
  const now = new Date();

  if (change === "publish") {
    const official = isOfficialSourceUrl(
      card.source.url,
      card.bank.entryUrls.map((e) => e.url),
    );
    if (!official) return { ok: false, error: "notOfficialSource" };
    try {
      await prisma.card.update({
        where: { id: cardId },
        data: { status: "published", publishedAt: now, verifiedAt: now, archivedAt: null },
      });
    } catch (error) {
      if (String(error).includes("published_card_provenance"))
        return { ok: false, error: "notOfficialSource" };
      throw error;
    }
    return { ok: true };
  }
  if (change === "archive") {
    await prisma.card.update({
      where: { id: cardId },
      data: { status: "archived", archivedAt: now },
    });
    return { ok: true };
  }
  await prisma.card.update({
    where: { id: cardId },
    data: { status: "draft", archivedAt: null },
  });
  return { ok: true };
}

/** Which status changes the admin list offers for a card in each status. */
export function statusChangesFor(status: string): CardStatusChange[] {
  if (status === "draft") return ["publish"];
  if (status === "published") return ["archive"];
  if (status === "archived") return ["restore", "publish"];
  return [];
}
