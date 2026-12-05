import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LogMailer } from "./mailer";
import { startTestDatabase, type TestDatabase } from "./test-database";
import {
  checkVerification,
  confirmVerification,
  hashToken,
  issueVerification,
  RESEND_INTERVAL_MS,
  VERIFY_TTL_MS,
} from "./verification";

let test: TestDatabase;
beforeAll(async () => {
  test = await startTestDatabase();
}, 60_000);
afterAll(async () => {
  await test?.close();
});

const BASE = "https://sift.example";
const T0 = new Date("2026-12-05T10:00:00Z");

function tokenFrom(mailer: LogMailer): string {
  const text = mailer.sent.at(-1)?.text ?? "";
  const match = /verify-email\?token=([A-Za-z0-9_-]{43})/.exec(text);
  if (!match?.[1]) throw new Error("no link in the email");
  return match[1];
}

async function newUser(email: string, locale: "ar" | "en" = "en") {
  return test.db.user.create({ data: { email, locale, passwordHash: "x" } });
}

describe("email verification (SFT-86)", () => {
  it("emails a link in the user's language and stores only a hash of the token", async () => {
    const user = await newUser("first@example.com", "ar");
    const mailer = new LogMailer();
    expect(
      await issueVerification(test.db, mailer, { userId: user.id, baseUrl: BASE, now: T0 }),
    ).toBe("sent");

    const message = mailer.sent[0];
    expect(message?.to).toBe("first@example.com");
    expect(message?.subject).toBe("أكّد بريدك الإلكتروني في Sift");
    expect(message?.html).toContain('dir="rtl"');
    const token = tokenFrom(mailer);
    expect(message?.text).toContain(`${BASE}/ar/verify-email?token=${token}`);

    const rows = await test.db.verificationToken.findMany({
      where: { identifier: `email-verify:${user.id}` },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.token).toBe(hashToken(token));
    expect(rows[0]?.token).not.toBe(token);
    expect(rows[0]?.expires.getTime()).toBe(T0.getTime() + VERIFY_TTL_MS);
  });

  it("does not verify on looking, then verifies once, and the link cannot be used again", async () => {
    const user = await newUser("once@example.com");
    const mailer = new LogMailer();
    await issueVerification(test.db, mailer, { userId: user.id, baseUrl: BASE, now: T0 });
    const token = tokenFrom(mailer);

    expect(await checkVerification(test.db, token, T0)).toBe("valid");
    expect(
      (await test.db.user.findUniqueOrThrow({ where: { id: user.id } })).emailVerified,
    ).toBeNull();

    expect(await confirmVerification(test.db, token, T0)).toBe("valid");
    const after = await test.db.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(after.emailVerified).toEqual(T0);
    expect(after.digestOptIn).toBe(true);

    expect(await confirmVerification(test.db, token, T0)).toBe("invalid");
    expect(await checkVerification(test.db, token, T0)).toBe("invalid");
  });

  it("rejects a link older than 24 hours and leaves the account unverified", async () => {
    const user = await newUser("late@example.com");
    const mailer = new LogMailer();
    await issueVerification(test.db, mailer, { userId: user.id, baseUrl: BASE, now: T0 });
    const token = tokenFrom(mailer);
    const later = new Date(T0.getTime() + VERIFY_TTL_MS + 1);

    expect(await checkVerification(test.db, token, later)).toBe("expired");
    expect(await confirmVerification(test.db, token, later)).toBe("expired");
    expect(
      (await test.db.user.findUniqueOrThrow({ where: { id: user.id } })).emailVerified,
    ).toBeNull();
  });

  it("sends at most one email a minute, and a new link replaces the old one", async () => {
    const user = await newUser("again@example.com");
    const mailer = new LogMailer();
    await issueVerification(test.db, mailer, { userId: user.id, baseUrl: BASE, now: T0 });
    const first = tokenFrom(mailer);

    const soon = new Date(T0.getTime() + 10_000);
    expect(
      await issueVerification(test.db, mailer, { userId: user.id, baseUrl: BASE, now: soon }),
    ).toBe("wait");
    expect(mailer.sent).toHaveLength(1);

    const minuteLater = new Date(T0.getTime() + RESEND_INTERVAL_MS + 1);
    expect(
      await issueVerification(test.db, mailer, {
        userId: user.id,
        baseUrl: BASE,
        now: minuteLater,
      }),
    ).toBe("sent");
    const second = tokenFrom(mailer);
    expect(second).not.toBe(first);
    expect(await checkVerification(test.db, first, minuteLater)).toBe("invalid");
    expect(await checkVerification(test.db, second, minuteLater)).toBe("valid");
  });

  it("clears a recorded bounce when the address is confirmed again", async () => {
    const user = await test.db.user.create({
      data: { email: "bounced@example.com", passwordHash: "x", emailBouncedAt: T0 },
    });
    const mailer = new LogMailer();
    await issueVerification(test.db, mailer, { userId: user.id, baseUrl: BASE, now: T0 });
    expect(await confirmVerification(test.db, tokenFrom(mailer), T0)).toBe("valid");
    expect(
      (await test.db.user.findUniqueOrThrow({ where: { id: user.id } })).emailBouncedAt,
    ).toBeNull();
  });

  it("sends nothing to an account that is already verified", async () => {
    const user = await test.db.user.create({
      data: { email: "done@example.com", passwordHash: "x", emailVerified: T0 },
    });
    const mailer = new LogMailer();
    expect(
      await issueVerification(test.db, mailer, { userId: user.id, baseUrl: BASE, now: T0 }),
    ).toBe("verified");
    expect(mailer.sent).toHaveLength(0);
  });

  it.each([undefined, "", "short", "x".repeat(43) + "!", "a".repeat(44)])(
    "treats %j as an invalid link",
    async (token) => {
      expect(await checkVerification(test.db, token, T0)).toBe("invalid");
      expect(await confirmVerification(test.db, token, T0)).toBe("invalid");
    },
  );

  it("does not accept a guessed token of the right shape", async () => {
    expect(await confirmVerification(test.db, "A".repeat(43), T0)).toBe("invalid");
  });
});
