/**
 * Synthetic catalogue for the SFT-47 checks (perf-check.ts and apps/web lib/catalogue-db.test.ts).
 * Every value here is invented and only ever written inside a transaction that rolls back, in an
 * isolated test database (see `assertIsolatedTestDatabase`). Nothing here is a real card.
 *
 * The data is deterministic (seeded PRNG) and deliberately awkward for the catalogue code: names
 * that differ only in case or accents, numbers inside names ("Card 2" before "Card 10"), Arabic
 * names with and without harakat, cards with no fee row, a NULL fee, a 0 fee, no reward tiers,
 * tiers in several units, unknown Sharia status and income, cards missing one translation, and
 * draft or archived cards that must never appear.
 */
import type { CardStatus, Prisma, RateUnit, RewardType, SpendingCategory } from "@prisma/client";

export interface SyntheticCatalogue {
  bankIds: string[];
  cardIds: string[];
  publishedCardIds: string[];
}

/** Refuse to run unless the database is a local, explicitly opted-in test database. */
export function assertIsolatedTestDatabase(): void {
  let hostname = "";
  try {
    hostname = new URL(process.env.DATABASE_URL ?? "").hostname;
  } catch {
    /* guarded below */
  }
  if (
    process.env.SIFT_TEST_DATABASE !== "1" ||
    process.env.NODE_ENV === "production" ||
    !["localhost", "127.0.0.1", "[::1]"].includes(hostname)
  )
    throw new Error("Use an isolated local PostgreSQL database and SIFT_TEST_DATABASE=1");
}

/** `items[index]`, which must exist. */
function nth<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`No item at ${index}`);
  return item;
}

/** mulberry32: a small deterministic PRNG, so every run builds the same catalogue. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BANK_NAMES: [en: string, ar: string][] = [
  ["Alpha Bank", "بنك ألفا"],
  ["alpha bank", "بَنْك أَلْفَا"],
  ["Beta Bank", "البنك بيتا"],
  ["Bank 2", "بنك 2"],
  ["Bank 10", "بنك 10"],
  ["Café Bank", "مصرف المقهى"],
  ["Cafe Bank", "مَصْرِف المَقْهَى"],
  ["Delta Finance", "دلتا للتمويل"],
  ["Émile Bank", "بنك إميل"],
  ["Gamma Bank", "بنك غاما"],
  ["Riyad Test Bank", "بنك الرِّيَاض التجريبي"],
  ["Zeta Bank", "بنك زيتا"],
];

const CARD_WORDS: [en: string, ar: string][] = [
  ["Gold", "الذهبية"],
  ["gold", "الذَّهَبِيَّة"],
  ["Silver", "الفضية"],
  ["Platinum", "البلاتينية"],
  ["Signature", "سيغنتشر"],
  ["Infinite", "إنفينيت"],
  ["Travel", "السفر"],
  ["Cashback", "الاسترداد النقدي"],
  ["Miles", "الأميال"],
  ["Classic", "الكلاسيكية"],
];

const REWARD_TYPES: RewardType[] = ["cashback", "points", "miles", "none"];
const UNITS: RateUnit[] = ["percent", "points_per_sar", "miles_per_sar"];
const UNIT_TYPE: Record<RateUnit, RewardType> = {
  percent: "cashback",
  points_per_sar: "points",
  miles_per_sar: "miles",
};
const CATEGORIES: SpendingCategory[] = ["general", "dining", "fuel", "travel", "online"];
const VERIFIED_AT = new Date("2026-10-21T09:00:00.000Z");

/**
 * Insert `cards` synthetic cards (about 85% published, the rest draft or archived) under ids
 * starting with `prefix`. Call it inside a transaction that rolls back.
 */
export async function insertSyntheticCatalogue(
  tx: Prisma.TransactionClient,
  { prefix, cards, seed = 47 }: { prefix: string; cards: number; seed?: number },
): Promise<SyntheticCatalogue> {
  const random = prng(seed);
  const pick = <T>(items: readonly T[]): T => nth(items, Math.floor(random() * items.length));
  // Host labels are lower-case letters and digits only (SFT-21 ASCII DNS policy).
  const host = prefix.toLowerCase().replace(/[^a-z0-9]/g, "") || "synthetic";

  const bankIds = BANK_NAMES.map((_, i) => `${prefix}_bank_${i}`);
  await tx.bank.createMany({
    data: BANK_NAMES.map(([nameEn, nameAr], i) => ({
      id: nth(bankIds, i),
      slug: `${prefix}-bank-${i}`,
      nameAr,
      nameEn,
      homepageUrl: `https://b${i}.${host}.example/`,
    })),
  });
  await tx.bankEntryUrl.createMany({
    data: bankIds.map((bankId, i) => ({
      id: `${bankId}_entry`,
      bankId,
      url: `https://b${i}.${host}.example/cards`,
    })),
  });

  const cardRows: Prisma.CardCreateManyInput[] = [];
  const sourceRows: Prisma.SourceCreateManyInput[] = [];
  const feeRows: Prisma.FeeCreateManyInput[] = [];
  const translationRows: Prisma.CardTranslationCreateManyInput[] = [];
  const tierRows: Prisma.RewardTierCreateManyInput[] = [];

  for (let i = 0; i < cards; i++) {
    const bankIndex = Math.floor(random() * bankIds.length);
    const bankId = nth(bankIds, bankIndex);
    const id = `${prefix}_card_${String(i).padStart(4, "0")}`;
    const roll = random();
    const status: CardStatus = roll < 0.85 ? "published" : roll < 0.93 ? "draft" : "archived";
    const url = `https://b${bankIndex}.${host}.example/cards/${i}`;
    sourceRows.push({ id: `${id}_src`, bankId, url, sourceType: "html", fetchedAt: VERIFIED_AT });

    const sharia = random();
    const income = random();
    cardRows.push({
      id,
      bankId,
      canonicalUrl: url,
      normalisedName: `synthetic ${i}`,
      status,
      rewardType: pick(REWARD_TYPES),
      shariaCompliant: sharia < 0.4 ? true : sharia < 0.7 ? false : null,
      minMonthlyIncome: income < 0.25 ? null : Math.round(3 + income * 27) * 1000,
      sourceId: `${id}_src`,
      verifiedAt: status === "published" || random() < 0.5 ? VERIFIED_AT : null,
    });

    // Fee: no row (10%), a row with a NULL annual fee (10%), free (15%), or a paid fee. Paid
    // fees repeat often so ties fall through to the name order.
    const fee = random();
    if (fee >= 0.1) {
      feeRows.push({
        cardId: id,
        annualFee: fee < 0.2 ? null : fee < 0.35 ? 0 : nth([99, 150, 250, 350.5, 500, 1000], i % 6),
      });
    }

    // Names: a word plus a number ("Gold 2", "Gold 10") so numeric collation matters, and the
    // same word in different cases or with harakat, so base-equal names tie.
    const [en, ar] = pick(CARD_WORDS);
    const n = 1 + Math.floor(random() * 12);
    const missing = random();
    if (missing >= 0.04)
      translationRows.push({ id: `${id}_en`, cardId: id, locale: "en", name: `${en} ${n}` });
    if (missing < 0.02 || missing >= 0.06)
      translationRows.push({
        id: `${id}_ar`,
        cardId: id,
        locale: "ar",
        name: `البطاقة ${ar} ${n}`,
      });

    // Tiers: none (15%) or 1-4, mostly in one unit, sometimes mixed, rates repeating for ties.
    const tierCount = random() < 0.15 ? 0 : 1 + Math.floor(random() * 4);
    const mainUnit = pick(UNITS);
    for (let t = 0; t < tierCount; t++) {
      const rateUnit = random() < 0.8 ? mainUnit : pick(UNITS);
      tierRows.push({
        id: `${id}_tier_${t}`,
        cardId: id,
        rewardType: UNIT_TYPE[rateUnit],
        spendingCategory: t === 0 ? "general" : pick(CATEGORIES),
        rate: pick([0.5, 1, 1.25, 2, 3, 5]),
        rateUnit,
        minSpend: random() < 0.5 ? null : pick([500, 1000, 5000]),
        sortOrder: t,
      });
    }
  }

  await tx.source.createMany({ data: sourceRows });
  await tx.card.createMany({ data: cardRows });
  await tx.fee.createMany({ data: feeRows });
  await tx.cardTranslation.createMany({ data: translationRows });
  await tx.rewardTier.createMany({ data: tierRows });
  // Flush the deferred publication constraints (SFT-21) now, not at the rolled-back commit.
  await tx.$executeRawUnsafe("SET CONSTRAINTS ALL IMMEDIATE");
  await tx.$executeRawUnsafe("SET CONSTRAINTS ALL DEFERRED");

  return {
    bankIds,
    cardIds: cardRows.map((c) => String(c.id)),
    publishedCardIds: cardRows.filter((c) => c.status === "published").map((c) => String(c.id)),
  };
}

/**
 * Hide every published card that is not synthetic (for example the catalogue seed CI loads), so
 * the checks see only their own data. Run inside the same rolled-back transaction.
 */
export async function hideOtherPublishedCards(
  tx: Prisma.TransactionClient,
  prefix: string,
): Promise<void> {
  await tx.$executeRaw`UPDATE card SET status = 'archived' WHERE status = 'published' AND NOT starts_with(id, ${prefix})`;
}
