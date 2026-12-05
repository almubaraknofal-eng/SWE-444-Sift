import { Prisma, type PrismaClient } from "@sift/db";
import { formatNumber, formatSAR } from "@/lib/format";
import { getTranslator, type Translator } from "@/lib/i18n";
import type { Locale } from "@/lib/locale";
import {
  button,
  cellStyle,
  colors,
  dirOf,
  emailDocument,
  escapeHtml,
  heading,
  link,
  mutedParagraph,
  paragraph,
  type Dir,
} from "./layout";
import type { EmailMessage, Mailer } from "./mailer";
import { materialField, type MaterialField } from "./material";

/**
 * The daily digest (S-54, SFT-88).
 *
 * 1. Fires on administrator approval, not detection: it reads card_change, which is written
 *    only when an administrator approves a change (S-50), and picks rows not yet notified.
 * 2. Material fields only (lib/email/material.ts). Other changes are stamped and never sent.
 * 3. One email per user per day, listing every shortlisted card that changed.
 *
 * Only users with a confirmed email, no recorded bounce and notifications on get mail.
 * A digest_send row (unique per user and day) is claimed before sending, so a retried run can
 * never send the same digest twice; the provider's idempotency key covers a crash mid-send.
 * A change is stamped notified only once everyone who should get it has been sent it.
 */

// ─── Building one email ──────────────────────────────────────────────────────

export interface DigestRow {
  label: string;
  before: string;
  now: string;
}

export interface DigestCard {
  name: string;
  bank: string;
  /** Link to the card on Sift; null for a withdrawn card (its page is gone). */
  cardUrl: string | null;
  sourceUrl: string | null;
  withdrawn: boolean;
  rows: DigestRow[];
}

function toNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value)))
    return Number(value);
  return null;
}

/** Render one stored before/after value for people. NULL is "not published", never 0. */
export function formatValue(
  value: unknown,
  field: MaterialField,
  locale: Locale,
  t: Translator,
  rateUnit?: string,
): string {
  if (value === null || value === undefined || value === "") return t("email.notPublished");
  if (field.kind === "boolean") {
    if (typeof value === "boolean") return value ? t("email.yes") : t("email.no");
    return String(value);
  }
  if (field.kind === "text" || field.kind === "status") return String(value);
  const n = toNumber(value);
  if (n === null) return String(value);
  if (field.kind === "sar") return t("email.amountSar", { amount: formatSAR(n, locale) });
  if (field.kind === "percent" || (field.kind === "rate" && rateUnit === "percent"))
    return t("email.percent", { amount: formatNumber(n, locale, { maximumFractionDigits: 3 }) });
  return formatNumber(n, locale, { maximumFractionDigits: 2 });
}

function cardBlock(d: Dir, t: Translator, card: DigestCard): string {
  const parts: string[] = [];
  parts.push(
    `<h2 style="${cellStyle(d, "margin:0 0 4px;font-size:18px;line-height:26px;font-weight:700;")}">${escapeHtml(card.name)}</h2>`,
  );
  parts.push(
    `<p style="${cellStyle(d, `margin:0 0 12px;font-size:14px;line-height:22px;color:${colors.muted};`)}">${escapeHtml(card.bank)}</p>`,
  );
  if (card.withdrawn)
    parts.push(paragraph(d, `<strong>${escapeHtml(t("email.digest.withdrawn"))}</strong>`));
  if (card.rows.length > 0) {
    const th = (text: string) =>
      `<th scope="col" dir="${d.dir}" style="${cellStyle(d, `padding:8px;border-bottom:1px solid ${colors.line};font-size:13px;color:${colors.muted};font-weight:600;`)}">${escapeHtml(text)}</th>`;
    const td = (text: string, bold = false) =>
      `<td dir="${d.dir}" style="${cellStyle(d, `padding:8px;border-bottom:1px solid ${colors.line};font-size:14px;line-height:20px;vertical-align:top;${bold ? "font-weight:600;" : ""}`)}">${escapeHtml(text)}</td>`;
    parts.push(
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" dir="${d.dir}" style="margin:0 0 12px;border-collapse:collapse;">` +
        `<tr>${th("")}${th(t("email.digest.before"))}${th(t("email.digest.now"))}</tr>` +
        card.rows.map((r) => `<tr>${td(r.label, true)}${td(r.before)}${td(r.now)}</tr>`).join("") +
        `</table>`,
    );
  }
  const links: string[] = [];
  if (card.cardUrl) links.push(link(card.cardUrl, t("email.digest.viewCard")));
  if (card.sourceUrl) links.push(link(card.sourceUrl, t("email.digest.bankSource")));
  if (links.length) parts.push(paragraph(d, links.join(" &nbsp;·&nbsp; "), "font-size:14px;"));
  return `<div style="margin:0 0 24px;padding:0 0 8px;border-bottom:1px solid ${colors.line};">${parts.join("\n")}</div>`;
}

export function digestEmail(
  locale: Locale,
  to: string,
  cards: DigestCard[],
  unsubscribeUrl: string,
  oneClickUrl: string,
): EmailMessage {
  const t = getTranslator(locale);
  const d = dirOf(locale);
  const body = [
    heading(d, t("email.digest.heading")),
    paragraph(d, escapeHtml(t("email.digest.intro"))),
    ...cards.map((card) => cardBlock(d, t, card)),
  ].join("\n");
  const footer =
    button(d, unsubscribeUrl, t("email.digest.unsubscribe")) +
    mutedParagraph(d, escapeHtml(t("email.digest.unsubscribeNote")));

  const text: string[] = [t("email.digest.heading"), "", t("email.digest.intro"), ""];
  for (const card of cards) {
    text.push(`${card.name} (${card.bank})`);
    if (card.withdrawn) text.push(`  ${t("email.digest.withdrawn")}`);
    for (const r of card.rows)
      text.push(
        `  ${r.label}: ${t("email.digest.before")} ${r.before} → ${t("email.digest.now")} ${r.now}`,
      );
    if (card.cardUrl) text.push(`  ${t("email.digest.viewCard")}: ${card.cardUrl}`);
    if (card.sourceUrl) text.push(`  ${t("email.digest.bankSource")}: ${card.sourceUrl}`);
    text.push("");
  }
  text.push(`${t("email.digest.unsubscribe")}: ${unsubscribeUrl}`, "", t("email.disclaimer"));

  return {
    to,
    subject: t("email.digest.subject"),
    html: emailDocument({
      locale,
      t,
      title: t("email.digest.subject"),
      preheader: t("email.digest.intro"),
      body,
      footer,
    }),
    text: text.join("\n"),
    // RFC 8058 one-click unsubscribe: Gmail and Outlook show their own "Unsubscribe" button.
    headers: {
      "List-Unsubscribe": `<${oneClickUrl}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
  };
}

// ─── The daily run ───────────────────────────────────────────────────────────

/** A digest_send claim older than this with no sent_at is from a crashed run: send it again. */
export const STALE_CLAIM_MS = 10 * 60 * 1000;

export interface DigestSummary {
  changes: number;
  material: number;
  recipients: number;
  sent: number;
  failed: number;
  /** Users skipped because today's digest was already sent; their changes wait for tomorrow. */
  deferred: number;
  stamped: number;
}

interface ChangeRow {
  id: string;
  cardId: string;
  fieldName: string;
  locale: Locale | null;
  oldValue: Prisma.JsonValue;
  newValue: Prisma.JsonValue;
  pendingRequest: { kind: string };
}

function isWithdrawal(change: ChangeRow): boolean {
  return (
    change.pendingRequest.kind === "withdrawal" ||
    (change.fieldName === "card.status" && change.newValue === "archived")
  );
}

/** UTC midnight of `now`: the day a digest_send row covers. */
export function digestDay(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

export async function runDigest(
  db: PrismaClient,
  mailer: Mailer,
  options: { baseUrl: string; now?: Date },
): Promise<DigestSummary> {
  const now = options.now ?? new Date();
  const summary: DigestSummary = {
    changes: 0,
    material: 0,
    recipients: 0,
    sent: 0,
    failed: 0,
    deferred: 0,
    stamped: 0,
  };

  const changes: ChangeRow[] = await db.cardChange.findMany({
    where: { notifiedAt: null, approvedAt: { lte: now } },
    orderBy: [{ approvedAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      cardId: true,
      fieldName: true,
      locale: true,
      oldValue: true,
      newValue: true,
      pendingRequest: { select: { kind: true } },
    },
  });
  summary.changes = changes.length;
  if (changes.length === 0) return summary;

  const material = changes.filter((c) => isWithdrawal(c) || materialField(c.fieldName));
  const ignored = changes.filter((c) => !material.includes(c)).map((c) => c.id);
  summary.material = material.length;
  // Changes that must wait for a later run (a recipient was deferred or a send failed).
  const holdBack = new Set<string>();

  if (material.length > 0) {
    const cardIds = [...new Set(material.map((c) => c.cardId))];
    const cards = await db.card.findMany({
      where: { id: { in: cardIds } },
      select: {
        id: true,
        status: true,
        bank: { select: { nameAr: true, nameEn: true } },
        source: { select: { url: true } },
        translations: { select: { locale: true, name: true } },
        rewardTiers: { select: { sortOrder: true, rateUnit: true } },
      },
    });
    const cardById = new Map(cards.map((c) => [c.id, c]));

    const entries = await db.shortlist.findMany({
      where: {
        cardId: { in: cardIds },
        user: { emailVerified: { not: null }, emailBouncedAt: null, digestOptIn: true },
      },
      select: {
        cardId: true,
        user: { select: { id: true, email: true, locale: true, unsubscribeToken: true } },
      },
    });
    const byUser = new Map<
      string,
      { user: (typeof entries)[number]["user"]; cardIds: Set<string> }
    >();
    for (const e of entries) {
      const slot = byUser.get(e.user.id) ?? { user: e.user, cardIds: new Set<string>() };
      slot.cardIds.add(e.cardId);
      byUser.set(e.user.id, slot);
    }

    // A change held back for one user stays unstamped, so later runs see it again. Never
    // send any user a change an earlier digest already gave them.
    const alreadySent = new Map<string, Set<string>>();
    if (byUser.size > 0) {
      const previous = await db.digestSend.findMany({
        where: {
          userId: { in: [...byUser.keys()] },
          sentAt: { not: null },
          changeIds: { hasSome: material.map((c) => c.id) },
        },
        select: { userId: true, changeIds: true },
      });
      for (const p of previous) {
        const set = alreadySent.get(p.userId) ?? new Set<string>();
        for (const id of p.changeIds) set.add(id);
        alreadySent.set(p.userId, set);
      }
    }

    const day = digestDay(now);
    for (const { user, cardIds: userCards } of byUser.values()) {
      const t = getTranslator(user.locale);
      const sentBefore = alreadySent.get(user.id);
      const userChanges = material.filter((c) => userCards.has(c.cardId) && !sentBefore?.has(c.id));
      const digestCards: DigestCard[] = [];
      const reported: string[] = [];
      for (const cardId of userCards) {
        const card = cardById.get(cardId);
        if (!card) continue;
        const cardChanges = userChanges.filter((c) => c.cardId === cardId);
        const withdrawn = cardChanges.some(isWithdrawal);
        const rows: DigestRow[] = [];
        for (const c of cardChanges) {
          const field = materialField(c.fieldName);
          if (!field || field.kind === "status") continue;
          if (field.locale && field.locale !== user.locale) continue;
          const unit = card.rewardTiers.find((tier) => tier.sortOrder === field.tier)?.rateUnit;
          rows.push({
            label: t(
              field.label,
              field.tier === undefined ? undefined : { number: field.tier + 1 },
            ),
            before: formatValue(c.oldValue, field, user.locale, t, unit),
            now: formatValue(c.newValue, field, user.locale, t, unit),
          });
        }
        if (!withdrawn && rows.length === 0) continue;
        reported.push(...cardChanges.map((c) => c.id));
        const name =
          card.translations.find((tr) => tr.locale === user.locale)?.name ??
          card.translations[0]?.name ??
          "";
        digestCards.push({
          name,
          bank: user.locale === "ar" ? card.bank.nameAr : card.bank.nameEn,
          cardUrl:
            withdrawn || card.status !== "published"
              ? null
              : `${options.baseUrl}/${user.locale}/cards/${card.id}`,
          sourceUrl: card.source?.url ?? null,
          withdrawn,
          rows,
        });
      }
      if (digestCards.length === 0) continue;
      summary.recipients += 1;

      // Claim today's digest for this user, or find an earlier claim.
      let claimId: string;
      try {
        const claim = await db.digestSend.create({
          data: { userId: user.id, digestDate: day, changeIds: reported },
          select: { id: true },
        });
        claimId = claim.id;
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2002")
          throw error;
        const existing = await db.digestSend.findUnique({
          where: { userId_digestDate: { userId: user.id, digestDate: day } },
          select: { id: true, sentAt: true, createdAt: true, changeIds: true },
        });
        const stale =
          existing &&
          !existing.sentAt &&
          now.getTime() - existing.createdAt.getTime() > STALE_CLAIM_MS;
        if (!existing || !stale) {
          // Already sent today (or another run is sending now): wait for tomorrow.
          summary.deferred += 1;
          for (const id of reported)
            if (!existing?.sentAt || !existing.changeIds.includes(id)) holdBack.add(id);
          continue;
        }
        claimId = existing.id;
        await db.digestSend.update({ where: { id: claimId }, data: { changeIds: reported } });
      }

      const unsubscribeUrl = `${options.baseUrl}/${user.locale}/unsubscribe?token=${encodeURIComponent(user.unsubscribeToken)}`;
      const oneClickUrl = `${options.baseUrl}/api/unsubscribe?token=${encodeURIComponent(user.unsubscribeToken)}`;
      try {
        const message = digestEmail(
          user.locale,
          user.email,
          digestCards,
          unsubscribeUrl,
          oneClickUrl,
        );
        const result = await mailer.send({ ...message, idempotencyKey: `digest-${claimId}` });
        await db.digestSend.update({
          where: { id: claimId },
          data: { sentAt: new Date(), providerMessageId: result.id },
        });
        summary.sent += 1;
      } catch (error) {
        console.error(
          `[digest] send failed for user ${user.id}:`,
          error instanceof Error ? error.message : error,
        );
        summary.failed += 1;
        // Release the claim so the next run retries, and keep these changes unstamped.
        await db.digestSend.delete({ where: { id: claimId } }).catch(() => undefined);
        for (const id of reported) holdBack.add(id);
      }
    }
  }

  const stamp = [...ignored, ...material.map((c) => c.id).filter((id) => !holdBack.has(id))];
  if (stamp.length > 0) {
    const { count } = await db.cardChange.updateMany({
      where: { id: { in: stamp }, notifiedAt: null },
      data: { notifiedAt: now },
    });
    summary.stamped = count;
  }
  return summary;
}
