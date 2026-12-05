import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@sift/db";
import { runDigest } from "./digest";
import { LogMailer, type EmailMessage, type Mailer } from "./mailer";
import { seedCard, startTestDatabase, type TestDatabase } from "./test-database";

let test: TestDatabase;
let db: PrismaClient;
beforeAll(async () => {
  test = await startTestDatabase();
  db = test.db;
}, 60_000);
afterAll(async () => {
  await test?.close();
});

const BASE = "https://sift.example";
const DAY1 = new Date("2026-12-05T05:00:00Z");
const DAY2 = new Date("2026-12-06T05:00:00Z");
const VERIFIED = new Date("2026-12-01T00:00:00Z");

beforeEach(async () => {
  // Each test starts from no changes, no digests, no users.
  await db.digestSend.deleteMany();
  await db.cardChange.deleteMany();
  await db.pendingRequest.deleteMany();
  await db.shortlist.deleteMany();
  await db.user.deleteMany();
});

let cardCounter = 0;
async function card(nameEn = "Gold Card", nameAr = "البطاقة الذهبية") {
  cardCounter += 1;
  return seedCard(db, { slug: `card-${cardCounter}`, nameEn, nameAr });
}

async function user(
  email: string,
  options: { locale?: "ar" | "en"; verified?: boolean; optIn?: boolean; bounced?: boolean } = {},
) {
  return db.user.create({
    data: {
      email,
      passwordHash: "x",
      locale: options.locale ?? "en",
      emailVerified: options.verified === false ? null : VERIFIED,
      digestOptIn: options.optIn ?? true,
      emailBouncedAt: options.bounced ? VERIFIED : null,
    },
  });
}

async function shortlist(userId: string, cardId: string) {
  await db.shortlist.create({ data: { userId, cardId } });
}

/** An approved change, as S-50's approval writes it. */
async function approve(
  cardId: string,
  changes: { field: string; old: unknown; new: unknown; locale?: "ar" | "en" }[],
  options: { kind?: "field_change" | "withdrawal"; at?: Date } = {},
) {
  const c = await db.card.findUniqueOrThrow({ where: { id: cardId } });
  const request = await db.pendingRequest.create({
    data: {
      kind: options.kind ?? "field_change",
      status: "approved",
      bankId: c.bankId,
      cardId,
      sourceId: c.sourceId,
      payload: {},
      reviewedAt: options.at ?? DAY1,
    },
  });
  for (const change of changes) {
    await db.cardChange.create({
      data: {
        cardId,
        pendingRequestId: request.id,
        fieldName: change.field,
        locale: change.locale ?? null,
        oldValue: change.old as never,
        newValue: change.new as never,
        approvedAt: new Date((options.at ?? DAY1).getTime() - 60_000),
      },
    });
  }
}

const sentTo = (mailer: LogMailer) => mailer.sent.map((m) => m.to).sort();

describe("daily digest (SFT-88)", () => {
  it("emails every verified, opted-in user who shortlisted the card, once", async () => {
    const gold = await card();
    const a = await user("a@example.com");
    const b = await user("b@example.com");
    const unverified = await user("unverified@example.com", { verified: false });
    const optedOut = await user("off@example.com", { optIn: false });
    const bounced = await user("bounced@example.com", { bounced: true });
    const elsewhere = await user("other@example.com");
    for (const u of [a, b, unverified, optedOut, bounced]) await shortlist(u.id, gold.id);
    await approve(gold.id, [{ field: "fee.annual_fee", old: "300", new: "450" }]);

    const mailer = new LogMailer();
    const summary = await runDigest(db, mailer, { baseUrl: BASE, now: DAY1 });

    expect(sentTo(mailer)).toEqual(["a@example.com", "b@example.com"]);
    expect(mailer.sent.map((m) => m.to)).not.toContain(elsewhere.email);
    expect(summary).toMatchObject({ material: 1, recipients: 2, sent: 2, failed: 0 });
    expect(await db.cardChange.count({ where: { notifiedAt: null } })).toBe(0);
  });

  it("names the card and bank, shows before and after, and links to the card and the bank", async () => {
    const gold = await card();
    const a = await user("a@example.com");
    await shortlist(a.id, gold.id);
    await approve(gold.id, [
      { field: "fee.annual_fee", old: "300", new: "450" },
      { field: "reward_tier.0.rate", old: 1, new: 1.5 },
      { field: "card.sharia_compliant", old: null, new: true },
    ]);

    const mailer = new LogMailer();
    await runDigest(db, mailer, { baseUrl: BASE, now: DAY1 });
    const message = mailer.sent[0] as EmailMessage;

    expect(message.subject).toBe("Changes to cards on your Sift shortlist");
    expect(message.text).toContain("Gold Card (Test Bank)");
    expect(message.text).toContain("Annual fee: Before SAR 300 → Now SAR 450");
    expect(message.text).toContain("Reward rate (tier 1): Before 1% → Now 1.5%");
    expect(message.text).toContain("Sharia-compliant: Before Not published → Now Yes");
    expect(message.text).toContain(`${BASE}/en/cards/${gold.id}`);
    expect(message.text).toContain(`https://bank.example/cards/`);
    expect(message.html).toContain("Gold Card");
    expect(message.headers?.["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(message.headers?.["List-Unsubscribe"]).toMatch(
      /^<https:\/\/sift\.example\/api\/unsubscribe\?token=/,
    );
    expect(message.text).toMatch(
      /Stop these emails: https:\/\/sift\.example\/en\/unsubscribe\?token=/,
    );
  });

  it("sends nothing for a change to a non-material field, and marks it handled", async () => {
    const gold = await card();
    const a = await user("a@example.com");
    await shortlist(a.id, gold.id);
    await approve(gold.id, [
      {
        field: "card_translation.en.benefits_description",
        old: "Old wording",
        new: "New wording",
        locale: "en",
      },
      { field: "card_translation.en.name", old: "Gold", new: "Gold Card", locale: "en" },
    ]);

    const mailer = new LogMailer();
    const summary = await runDigest(db, mailer, { baseUrl: BASE, now: DAY1 });
    expect(mailer.sent).toHaveLength(0);
    expect(summary).toMatchObject({ changes: 2, material: 0, stamped: 2 });
  });

  it("puts three changed cards in one email", async () => {
    const a = await user("a@example.com");
    const cards = [await card("One"), await card("Two"), await card("Three")];
    for (const c of cards) {
      await shortlist(a.id, c.id);
      await approve(c.id, [{ field: "fee.late_payment_fee", old: "100", new: "150" }]);
    }
    const mailer = new LogMailer();
    await runDigest(db, mailer, { baseUrl: BASE, now: DAY1 });
    expect(mailer.sent).toHaveLength(1);
    for (const name of ["One", "Two", "Three"])
      expect(mailer.sent[0]?.text).toContain(`${name} (Test Bank)`);
  });

  it("writes in the user's language, right to left in Arabic", async () => {
    const gold = await card();
    const a = await user("ar@example.com", { locale: "ar" });
    await shortlist(a.id, gold.id);
    await approve(gold.id, [
      { field: "fee.annual_fee", old: "300", new: "450" },
      // An English-only prose change is not shown to an Arabic reader.
      { field: "card_translation.en.eligibility", old: "Saudis", new: "Everyone", locale: "en" },
      { field: "card_translation.ar.eligibility", old: "السعوديون", new: "الجميع", locale: "ar" },
    ]);
    const mailer = new LogMailer();
    await runDigest(db, mailer, { baseUrl: BASE, now: DAY1 });
    const message = mailer.sent[0] as EmailMessage;
    expect(message.subject).toBe("تغييرات على بطاقات قائمتك المختصرة في Sift");
    expect(message.text).toContain("البطاقة الذهبية (بنك الاختبار)");
    expect(message.text).toContain("الرسوم السنوية: قبل 300 ريال → الآن 450 ريال");
    expect(message.text).toContain("شروط الأهلية: قبل السعوديون → الآن الجميع");
    expect(message.text).not.toContain("Everyone");
    expect(message.html).toContain('<html lang="ar" dir="rtl">');
    expect(message.html).toContain("direction:rtl;text-align:right");
    expect(message.text).toContain(`${BASE}/ar/cards/${gold.id}`);
  });

  it("says a withdrawn card is no longer offered, without linking to its removed page", async () => {
    const gold = await card();
    const a = await user("a@example.com");
    await shortlist(a.id, gold.id);
    await db.card.update({
      where: { id: gold.id },
      data: { status: "archived", archivedAt: DAY1 },
    });
    await approve(gold.id, [{ field: "card.status", old: "published", new: "archived" }], {
      kind: "withdrawal",
    });

    const mailer = new LogMailer();
    await runDigest(db, mailer, { baseUrl: BASE, now: DAY1 });
    expect(mailer.sent[0]?.text).toContain("This card is no longer offered by the bank.");
    expect(mailer.sent[0]?.text).not.toContain(`/en/cards/${gold.id}`);
  });

  it("never sends the same digest twice when the run is repeated", async () => {
    const gold = await card();
    const a = await user("a@example.com");
    await shortlist(a.id, gold.id);
    await approve(gold.id, [{ field: "fee.annual_fee", old: "300", new: "450" }]);

    const mailer = new LogMailer();
    await runDigest(db, mailer, { baseUrl: BASE, now: DAY1 });
    await runDigest(db, mailer, { baseUrl: BASE, now: new Date(DAY1.getTime() + 60_000) });
    await runDigest(db, mailer, { baseUrl: BASE, now: DAY2 });
    expect(mailer.sent).toHaveLength(1);
    expect(await db.digestSend.count()).toBe(1);
  });

  it("holds a change approved after today's digest until tomorrow, without repeating anyone", async () => {
    const gold = await card();
    const silver = await card("Silver Card");
    const a = await user("a@example.com");
    const b = await user("b@example.com");
    await shortlist(a.id, gold.id);
    await approve(gold.id, [{ field: "fee.annual_fee", old: "300", new: "450" }]);
    const mailer = new LogMailer();
    await runDigest(db, mailer, { baseUrl: BASE, now: DAY1 });

    // Later the same day: a change to a card both users hold. A already had today's email.
    await shortlist(a.id, silver.id);
    await shortlist(b.id, silver.id);
    await approve(silver.id, [{ field: "fee.issuance_fee", old: "0", new: "50" }], {
      at: new Date(DAY1.getTime() + 3 * 3600_000),
    });
    const later = await runDigest(db, mailer, {
      baseUrl: BASE,
      now: new Date(DAY1.getTime() + 4 * 3600_000),
    });
    expect(later).toMatchObject({ sent: 1, deferred: 1 });
    expect(mailer.sent.at(-1)?.to).toBe("b@example.com");

    await runDigest(db, mailer, { baseUrl: BASE, now: DAY2 });
    const forA = mailer.sent.filter((m) => m.to === "a@example.com");
    const forB = mailer.sent.filter((m) => m.to === "b@example.com");
    expect(forA).toHaveLength(2);
    expect(forA[1]?.text).toContain("Silver Card");
    expect(forA[1]?.text).not.toContain("Gold Card");
    expect(forB).toHaveLength(1);
    expect(await db.cardChange.count({ where: { notifiedAt: null } })).toBe(0);
  });

  it("retries a failed send on the next run and keeps the change until it goes out", async () => {
    const gold = await card();
    const a = await user("a@example.com");
    await shortlist(a.id, gold.id);
    await approve(gold.id, [{ field: "fee.annual_fee", old: "300", new: "450" }]);

    const failing: Mailer = {
      name: "failing",
      async send() {
        throw new Error("provider down");
      },
    };
    const first = await runDigest(db, failing, { baseUrl: BASE, now: DAY1 });
    expect(first).toMatchObject({ sent: 0, failed: 1 });
    expect(await db.digestSend.count()).toBe(0);
    expect(await db.cardChange.count({ where: { notifiedAt: null } })).toBe(1);

    const mailer = new LogMailer();
    const second = await runDigest(db, mailer, {
      baseUrl: BASE,
      now: new Date(DAY1.getTime() + 3600_000),
    });
    expect(second).toMatchObject({ sent: 1, failed: 0 });
    expect(mailer.sent).toHaveLength(1);
    expect(await db.cardChange.count({ where: { notifiedAt: null } })).toBe(0);
  });

  it("passes the provider an idempotency key tied to the user's day", async () => {
    const gold = await card();
    const a = await user("a@example.com");
    await shortlist(a.id, gold.id);
    await approve(gold.id, [{ field: "fee.annual_fee", old: "300", new: "450" }]);
    const mailer = new LogMailer();
    await runDigest(db, mailer, { baseUrl: BASE, now: DAY1 });
    const row = await db.digestSend.findFirstOrThrow();
    expect(mailer.sent[0]?.idempotencyKey).toBe(`digest-${row.id}`);
    expect(row.sentAt).not.toBeNull();
  });
});
