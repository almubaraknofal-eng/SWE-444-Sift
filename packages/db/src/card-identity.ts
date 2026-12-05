import {
  canonicalCardUrl,
  isOfficialSourceUrl,
  normaliseCardName,
  normalizeSourceUrl,
} from "@sift/schema";
import { Prisma } from "@prisma/client";
import { prisma } from "./client.js";

export function discoveryIdentityUrl(raw: string): string | null {
  const normalized = normalizeSourceUrl(raw);
  return normalized ? canonicalCardUrl(new URL(normalized)) : null;
}

const identitySelect = {
  id: true,
  canonicalUrl: true,
  normalisedName: true,
  status: true,
  updatedAt: true,
  createdAt: true,
  publishedAt: true,
  consecutiveAbsences: true,
  lastSeenAt: true,
  sourceId: true,
} satisfies Prisma.CardSelect;

export function findBankCardIdentities(db: Prisma.TransactionClient, bankId: string) {
  return db.card.findMany({ where: { bankId }, select: identitySelect });
}

type CardIdentity = Awaited<ReturnType<typeof findBankCardIdentities>>[number];

export function classifyCardIdentity(
  cards: readonly CardIdentity[],
  url: string | null,
  name?: string,
) {
  if (url === null) return { identity: "unresolved" } as const;
  // Older catalogue rows can carry tracking parameters. Compare without rewriting their URLs.
  const owners = cards.filter((card) => discoveryIdentityUrl(card.canonicalUrl) === url);
  if (owners.length) {
    const [owner] = owners;
    return owners.length === 1 && owner?.status === "published"
      ? ({ identity: "potential_change", matchedCardId: owner.id } as const)
      : ({ identity: "unresolved" } as const);
  }
  const normalizedName = name && normaliseCardName(name);
  const matches = normalizedName
    ? cards.filter((card) => card.status === "published" && card.normalisedName === normalizedName)
    : [];
  return matches.length
    ? ({ identity: "possible_match", proposedUrl: url, matches } as const)
    : ({ identity: "new_card" } as const);
}

export async function listCardUrlMatches(locale: "ar" | "en") {
  const matches = await prisma.cardUrlMatch.findMany({
    where: { confirmedAt: null, card: { status: "published" } },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    include: {
      card: {
        select: {
          bankId: true,
          updatedAt: true,
          canonicalUrl: true,
          normalisedName: true,
          translations: { where: { locale }, select: { name: true } },
          bank: { select: { nameAr: true, nameEn: true } },
        },
      },
    },
  });
  const current = matches.filter(
    (match) => match.card.updatedAt.getTime() === match.cardVersion.getTime(),
  );
  if (!current.length) return current;
  const owners = await prisma.card.findMany({
    where: { bankId: { in: [...new Set(current.map((match) => match.card.bankId))] } },
    select: { bankId: true, canonicalUrl: true },
  });
  const occupied = new Set(
    owners.map((owner) => JSON.stringify([owner.bankId, discoveryIdentityUrl(owner.canonicalUrl)])),
  );
  return current.filter(
    (match) => !occupied.has(JSON.stringify([match.card.bankId, match.proposedUrl])),
  );
}

/** Apply the stored proposal to the same card version. Source records remain provenance. */
export async function confirmCardUrlMatch(
  id: string,
  reviewerId: string,
  db = prisma,
): Promise<boolean> {
  try {
    return await db.$transaction(async (tx) => {
      const match = await tx.cardUrlMatch.findUnique({
        where: { id },
        include: {
          card: {
            select: { bankId: true, bank: { select: { entryUrls: { select: { url: true } } } } },
          },
        },
      });
      if (!match) return false;
      if (match.confirmedAt) return true;
      const { bankId, bank } = match.card;
      if (
        !isOfficialSourceUrl(
          match.proposedUrl,
          bank.entryUrls.map(({ url }) => url),
        )
      )
        return false;
      const owners = await findBankCardIdentities(tx, bankId);
      if (owners.some((owner) => discoveryIdentityUrl(owner.canonicalUrl) === match.proposedUrl))
        return false;

      const now = new Date();
      const updated = await tx.card.updateMany({
        where: {
          id: match.cardId,
          bankId,
          canonicalUrl: match.previousUrl,
          updatedAt: match.cardVersion,
          status: "published",
        },
        data: { canonicalUrl: match.proposedUrl, updatedAt: now },
      });
      if (!updated.count) return false;
      await tx.cardUrlMatch.update({
        where: { id },
        data: { confirmedAt: now, confirmedById: reviewerId },
      });
      return true;
    });
  } catch (error) {
    // A competing update can claim the bank's new URL after the occupancy check.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")
      return false;
    throw error;
  }
}
