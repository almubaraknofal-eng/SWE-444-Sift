import { createHmac, timingSafeEqual } from "node:crypto";
import type { PrismaClient } from "@sift/db";

/**
 * Bounce and complaint reports from the email provider (T-15, S-53).
 *
 * Resend signs webhooks the Svix way: HMAC-SHA256 over "<svix-id>.<svix-timestamp>.<body>"
 * with the endpoint secret ("whsec_<base64>"), sent as "v1,<base64 signature>" (several may be
 * listed, space-separated, while a secret is rotated). Reports older than five minutes are
 * refused so a captured request cannot be replayed later.
 */

export const TOLERANCE_SECONDS = 5 * 60;

export function verifySignature(options: {
  secret: string;
  id: string | null;
  timestamp: string | null;
  signature: string | null;
  body: string;
  nowSeconds?: number;
}): boolean {
  const { secret, id, timestamp, signature, body } = options;
  if (!secret || !id || !timestamp || !signature) return false;
  const ts = Number(timestamp);
  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (!Number.isInteger(ts) || Math.abs(now - ts) > TOLERANCE_SECONDS) return false;

  const key = Buffer.from(secret.startsWith("whsec_") ? secret.slice(6) : secret, "base64");
  if (key.length === 0) return false;
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest();
  return signature.split(" ").some((part) => {
    const [version, value] = part.split(",", 2);
    if (version !== "v1" || !value) return false;
    const given = Buffer.from(value, "base64");
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

export type WebhookOutcome = "bounced" | "soft-bounce" | "complained" | "ignored";

interface ProviderEvent {
  type?: unknown;
  data?: { to?: unknown; bounce?: { type?: unknown } };
}

function recipients(event: ProviderEvent): string[] {
  const to = event.data?.to;
  const list = Array.isArray(to) ? to : typeof to === "string" ? [to] : [];
  return list
    .filter((x): x is string => typeof x === "string")
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Apply one verified event.
 * - Hard bounce: the address is bad. Record it and mark the email unverified (S-53), so
 *   nothing more is sent until the user confirms an address again.
 * - Complaint (marked as spam): record it and turn notifications off (S-55).
 * - Soft bounce (mailbox full, temporary): nothing; the provider retries.
 */
export async function applyProviderEvent(
  db: PrismaClient,
  event: ProviderEvent,
  now: Date = new Date(),
): Promise<WebhookOutcome> {
  const emails = recipients(event);
  if (emails.length === 0) return "ignored";
  if (event.type === "email.bounced") {
    const kind = typeof event.data?.bounce?.type === "string" ? event.data.bounce.type : "";
    if (/transient|soft|temporary/i.test(kind)) return "soft-bounce";
    await db.user.updateMany({
      where: { email: { in: emails } },
      data: { emailBouncedAt: now, emailVerified: null },
    });
    return "bounced";
  }
  if (event.type === "email.complained") {
    await db.user.updateMany({
      where: { email: { in: emails } },
      data: { emailBouncedAt: now, digestOptIn: false },
    });
    return "complained";
  }
  return "ignored";
}
