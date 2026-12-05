import type { PrismaClient } from "@sift/db";

/**
 * Notification preferences (S-55, SFT-89). Turning emails off never touches the shortlist.
 *
 * Unsubscribe links carry the user's unsubscribe_token (a random cuid, unique per user), so
 * they work without signing in and reveal nothing about the account.
 */

export function isUnsubscribeToken(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9]{20,40}$/i.test(value);
}

/** Turn notifications off for the owner of this token. False when the token is unknown. */
export async function unsubscribeByToken(db: PrismaClient, token: unknown): Promise<boolean> {
  if (!isUnsubscribeToken(token)) return false;
  const { count } = await db.user.updateMany({
    where: { unsubscribeToken: token },
    data: { digestOptIn: false },
  });
  return count === 1;
}

/** Turn notifications back on from the unsubscribe page. */
export async function resubscribeByToken(db: PrismaClient, token: unknown): Promise<boolean> {
  if (!isUnsubscribeToken(token)) return false;
  const { count } = await db.user.updateMany({
    where: { unsubscribeToken: token },
    data: { digestOptIn: true },
  });
  return count === 1;
}

export async function setDigestOptIn(db: PrismaClient, userId: string, on: boolean): Promise<void> {
  await db.user.update({ where: { id: userId }, data: { digestOptIn: on } });
}

export interface NotificationStatus {
  email: string;
  verified: boolean;
  bounced: boolean;
  optedIn: boolean;
}

export async function notificationStatus(
  db: PrismaClient,
  userId: string,
): Promise<NotificationStatus | null> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { email: true, emailVerified: true, emailBouncedAt: true, digestOptIn: true },
  });
  if (!user) return null;
  return {
    email: user.email,
    verified: Boolean(user.emailVerified),
    bounced: Boolean(user.emailBouncedAt),
    optedIn: user.digestOptIn,
  };
}
