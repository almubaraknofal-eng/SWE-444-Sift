import { createHash, randomBytes } from "node:crypto";
import type { PrismaClient } from "@sift/db";
import { getTranslator } from "@/lib/i18n";
import type { Locale } from "@/lib/locale";
import {
  button,
  emailDocument,
  heading,
  link,
  mutedParagraph,
  paragraph,
  dirOf,
  escapeHtml,
} from "./layout";
import type { EmailMessage, Mailer } from "./mailer";

/**
 * Email verification (S-53, SFT-86).
 *
 * - A link works once and for 24 hours.
 * - The link carries a 256-bit random token; only its SHA-256 hash is stored, in Auth.js's
 *   verification_token table, so a database leak gives no working links.
 * - Asking again replaces the previous link, and at most one email per minute is sent.
 * - Confirming sets email_verified, clears a recorded bounce, and turns notifications on:
 *   the email the user confirmed says that confirming lets Sift email them about changes.
 */

export const VERIFY_TTL_MS = 24 * 60 * 60 * 1000;
export const RESEND_INTERVAL_MS = 60 * 1000;
const IDENTIFIER_PREFIX = "email-verify:";

export function identifierFor(userId: string): string {
  return `${IDENTIFIER_PREFIX}${userId}`;
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Tokens are base64url of 32 random bytes: 43 characters. Anything else is rejected early. */
export function isTokenShape(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
}

export function verificationUrl(baseUrl: string, locale: Locale, token: string): string {
  return `${baseUrl}/${locale}/verify-email?token=${encodeURIComponent(token)}`;
}

export function verificationEmail(locale: Locale, to: string, url: string): EmailMessage {
  const t = getTranslator(locale);
  const d = dirOf(locale);
  const body = [
    heading(d, t("email.verify.heading")),
    paragraph(d, escapeHtml(t("email.verify.body"))),
    button(d, url, t("email.verify.button")),
    mutedParagraph(d, `${escapeHtml(t("email.verify.linkHint"))}<br>${link(url, url)}`),
    mutedParagraph(d, escapeHtml(t("email.verify.ignore"))),
  ].join("\n");
  return {
    to,
    subject: t("email.verify.subject"),
    html: emailDocument({
      locale,
      t,
      title: t("email.verify.subject"),
      preheader: t("email.verify.body"),
      body,
    }),
    text: [
      t("email.verify.heading"),
      "",
      t("email.verify.body"),
      "",
      `${t("email.verify.button")}: ${url}`,
      "",
      t("email.verify.ignore"),
      "",
      t("email.disclaimer"),
    ].join("\n"),
  };
}

export type IssueResult = "sent" | "wait" | "verified" | "missing";

/**
 * Create a new link for a user and email it. Earlier links stop working. A failure to send is
 * thrown to the caller (registration catches it, so the account still exists).
 */
export async function issueVerification(
  db: PrismaClient,
  mailer: Mailer,
  options: { userId: string; baseUrl: string; now?: Date },
): Promise<IssueResult> {
  const now = options.now ?? new Date();
  const user = await db.user.findUnique({
    where: { id: options.userId },
    select: { id: true, email: true, locale: true, emailVerified: true },
  });
  if (!user) return "missing";
  if (user.emailVerified) return "verified";

  const identifier = identifierFor(user.id);
  // A token's creation time is its expiry minus the TTL.
  const recent = await db.verificationToken.findFirst({
    where: {
      identifier,
      expires: { gt: new Date(now.getTime() + VERIFY_TTL_MS - RESEND_INTERVAL_MS) },
    },
    select: { expires: true },
  });
  if (recent) return "wait";

  const token = randomBytes(32).toString("base64url");
  await db.$transaction([
    db.verificationToken.deleteMany({ where: { identifier } }),
    db.verificationToken.create({
      data: {
        identifier,
        token: hashToken(token),
        expires: new Date(now.getTime() + VERIFY_TTL_MS),
      },
    }),
  ]);
  const url = verificationUrl(options.baseUrl, user.locale, token);
  await mailer.send(verificationEmail(user.locale, user.email, url));
  return "sent";
}

export type TokenState = "valid" | "expired" | "invalid";

/** Look a link up without using it (the confirm page shows a button; the button uses it). */
export async function checkVerification(
  db: PrismaClient,
  token: unknown,
  now: Date = new Date(),
): Promise<TokenState> {
  if (!isTokenShape(token)) return "invalid";
  const row = await db.verificationToken.findFirst({
    where: { token: hashToken(token), identifier: { startsWith: IDENTIFIER_PREFIX } },
    select: { expires: true },
  });
  if (!row) return "invalid";
  return row.expires <= now ? "expired" : "valid";
}

/**
 * Use a link. Deleting the row first makes it single-use even if two requests race: only the
 * request whose delete removed the row goes on to verify the account.
 */
export async function confirmVerification(
  db: PrismaClient,
  token: unknown,
  now: Date = new Date(),
): Promise<TokenState> {
  if (!isTokenShape(token)) return "invalid";
  const hashed = hashToken(token);
  const row = await db.verificationToken.findFirst({
    where: { token: hashed, identifier: { startsWith: IDENTIFIER_PREFIX } },
  });
  if (!row) return "invalid";
  const { count } = await db.verificationToken.deleteMany({
    where: { identifier: row.identifier, token: hashed },
  });
  if (count !== 1) return "invalid";
  if (row.expires <= now) return "expired";
  const userId = row.identifier.slice(IDENTIFIER_PREFIX.length);
  const updated = await db.user.updateMany({
    where: { id: userId },
    data: { emailVerified: now, emailBouncedAt: null, digestOptIn: true },
  });
  return updated.count === 1 ? "valid" : "invalid";
}
