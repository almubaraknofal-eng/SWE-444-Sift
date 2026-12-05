import type { Locale } from "@prisma/client";
import { prisma } from "./client.js";

/**
 * Shortlists (SFT-42, SFT-43). Every function takes the user id from a server-validated session
 * (never from the browser), so one user can never read or change another user's shortlist.
 */

/** Ids of the cards a user has saved, to show "Saved" on the catalogue and detail pages. */
export async function findShortlistCardIds(userId: string): Promise<string[]> {
  const rows = await prisma.shortlist.findMany({ where: { userId }, select: { cardId: true } });
  return rows.map((row) => row.cardId);
}

/**
 * A user's shortlist, newest first, including cards that are no longer published. Those are
 * returned with their status so the page can say "no longer available" instead of hiding them.
 */
export function findShortlist(userId: string, locale: Locale) {
  return prisma.shortlist.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    select: {
      cardId: true,
      createdAt: true,
      card: {
        select: {
          status: true,
          bank: { select: { nameAr: true, nameEn: true } },
          fee: { select: { annualFee: true } },
          translations: { where: { locale }, select: { name: true } },
        },
      },
    },
  });
}

export type ShortlistRow = Awaited<ReturnType<typeof findShortlist>>[number];

/**
 * Save a card. Only a published card can be added; saving one twice is a no-op. Returns false
 * when the card does not exist or is not published.
 */
export async function addToShortlist(userId: string, cardId: string): Promise<boolean> {
  const card = await prisma.card.findFirst({
    where: { id: cardId, status: "published" },
    select: { id: true },
  });
  if (!card) return false;
  await prisma.shortlist.upsert({
    where: { userId_cardId: { userId, cardId } },
    create: { userId, cardId },
    update: {},
  });
  return true;
}

/** Remove a card from a user's shortlist. Removing a card that is not there is a no-op. */
export async function removeFromShortlist(userId: string, cardId: string): Promise<void> {
  await prisma.shortlist.deleteMany({ where: { userId, cardId } });
}
