import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getMailer, LogMailer, ResendMailer, EmailSendError } from "./mailer";
import { isMaterial, materialField } from "./material";
import { escapeHtml } from "./layout";
import {
  isUnsubscribeToken,
  resubscribeByToken,
  setDigestOptIn,
  unsubscribeByToken,
} from "./preferences";
import { startTestDatabase, seedCard, type TestDatabase } from "./test-database";
import { applyProviderEvent, verifySignature } from "./webhook";

let test: TestDatabase;
beforeAll(async () => {
  test = await startTestDatabase();
}, 60_000);
afterAll(async () => {
  await test?.close();
});

const SECRET_BYTES = Buffer.from("sift-webhook-test-secret-32bytes!");
const SECRET = `whsec_${SECRET_BYTES.toString("base64")}`;
function sign(id: string, ts: number, body: string, key = SECRET_BYTES) {
  return `v1,${createHmac("sha256", key).update(`${id}.${ts}.${body}`).digest("base64")}`;
}

describe("provider webhook signature (SFT-85)", () => {
  const body = JSON.stringify({ type: "email.bounced", data: { to: ["x@example.com"] } });
  const now = 1_800_000_000;

  it("accepts a correctly signed, recent report", () => {
    expect(
      verifySignature({
        secret: SECRET,
        id: "msg_1",
        timestamp: String(now),
        signature: sign("msg_1", now, body),
        body,
        nowSeconds: now,
      }),
    ).toBe(true);
  });

  it("accepts any one valid signature in a rotated list", () => {
    const signature = `v1,AAAA ${sign("msg_1", now, body)}`;
    expect(
      verifySignature({
        secret: SECRET,
        id: "msg_1",
        timestamp: String(now),
        signature,
        body,
        nowSeconds: now,
      }),
    ).toBe(true);
  });

  it.each([
    ["a changed body", { body: body.replace("x@", "y@") }],
    ["another secret", { signature: sign("msg_1", now, body, Buffer.from("another-secret")) }],
    ["a replay older than five minutes", { nowSeconds: now + 301 }],
    ["missing headers", { id: null }],
  ])("refuses %s", (_label, change) => {
    expect(
      verifySignature({
        secret: SECRET,
        id: "msg_1",
        timestamp: String(now),
        signature: sign("msg_1", now, body),
        body,
        nowSeconds: now,
        ...change,
      }),
    ).toBe(false);
  });
});

describe("bounces and complaints (SFT-85, SFT-86)", () => {
  const T = new Date("2026-12-05T10:00:00Z");

  it("a hard bounce stops mail and makes the address unverified", async () => {
    const u = await test.db.user.create({
      data: { email: "hard@example.com", passwordHash: "x", emailVerified: T, digestOptIn: true },
    });
    expect(
      await applyProviderEvent(
        test.db,
        {
          type: "email.bounced",
          data: { to: ["Hard@Example.com"], bounce: { type: "Permanent" } },
        },
        T,
      ),
    ).toBe("bounced");
    const after = await test.db.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(after.emailVerified).toBeNull();
    expect(after.emailBouncedAt).toEqual(T);
  });

  it("a soft bounce changes nothing", async () => {
    const u = await test.db.user.create({
      data: { email: "soft@example.com", passwordHash: "x", emailVerified: T },
    });
    expect(
      await applyProviderEvent(
        test.db,
        {
          type: "email.bounced",
          data: { to: ["soft@example.com"], bounce: { type: "Transient" } },
        },
        T,
      ),
    ).toBe("soft-bounce");
    expect((await test.db.user.findUniqueOrThrow({ where: { id: u.id } })).emailVerified).toEqual(
      T,
    );
  });

  it("a spam complaint turns notifications off and stops mail", async () => {
    const u = await test.db.user.create({
      data: {
        email: "complain@example.com",
        passwordHash: "x",
        emailVerified: T,
        digestOptIn: true,
      },
    });
    expect(
      await applyProviderEvent(
        test.db,
        { type: "email.complained", data: { to: ["complain@example.com"] } },
        T,
      ),
    ).toBe("complained");
    const after = await test.db.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(after.digestOptIn).toBe(false);
    expect(after.emailBouncedAt).toEqual(T);
  });

  it("ignores other events", async () => {
    expect(
      await applyProviderEvent(
        test.db,
        { type: "email.delivered", data: { to: ["x@example.com"] } },
        T,
      ),
    ).toBe("ignored");
    expect(await applyProviderEvent(test.db, { type: "email.bounced" }, T)).toBe("ignored");
  });
});

describe("notification preferences (SFT-89)", () => {
  it("unsubscribes by token without signing in, and leaves the shortlist alone", async () => {
    const card = await seedCard(test.db, { slug: "pref-card", nameEn: "Pref", nameAr: "تفضيل" });
    const u = await test.db.user.create({
      data: {
        email: "pref@example.com",
        passwordHash: "x",
        digestOptIn: true,
        shortlists: { create: { cardId: card.id } },
      },
    });
    expect(isUnsubscribeToken(u.unsubscribeToken)).toBe(true);
    expect(await unsubscribeByToken(test.db, u.unsubscribeToken)).toBe(true);
    const after = await test.db.user.findUniqueOrThrow({
      where: { id: u.id },
      include: { shortlists: true },
    });
    expect(after.digestOptIn).toBe(false);
    expect(after.shortlists).toHaveLength(1);

    expect(await resubscribeByToken(test.db, u.unsubscribeToken)).toBe(true);
    expect((await test.db.user.findUniqueOrThrow({ where: { id: u.id } })).digestOptIn).toBe(true);

    await setDigestOptIn(test.db, u.id, false);
    expect((await test.db.user.findUniqueOrThrow({ where: { id: u.id } })).digestOptIn).toBe(false);
  });

  it.each([undefined, "", "not a token!", "x".repeat(80), "c0000000000000000000000unknown"])(
    "rejects the unsubscribe token %j",
    async (token) => {
      expect(await unsubscribeByToken(test.db, token)).toBe(false);
    },
  );
});

describe("mailer (SFT-85)", () => {
  it("sends through Resend with the key, sender, idempotency key and headers", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ id: "re_123" }), { status: 200 }));
    const mailer = new ResendMailer("re_key", "Sift <n@sift.example>", fetcher);
    const result = await mailer.send({
      to: "a@example.com",
      subject: "S",
      html: "<p>H</p>",
      text: "T",
      headers: { "List-Unsubscribe": "<https://x>" },
      idempotencyKey: "digest-1",
    });
    expect(result.id).toBe("re_123");
    const [url, init] = fetcher.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer re_key");
    expect((init.headers as Record<string, string>)["Idempotency-Key"]).toBe("digest-1");
    expect(JSON.parse(String(init.body))).toMatchObject({
      from: "Sift <n@sift.example>",
      to: ["a@example.com"],
      headers: { "List-Unsubscribe": "<https://x>" },
    });
  });

  it("reports a rejected message without leaking the key", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response("{}", { status: 422 }));
    const mailer = new ResendMailer("re_secret_key", "Sift <n@sift.example>", fetcher);
    const error = await mailer
      .send({ to: "a@example.com", subject: "S", html: "", text: "" })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EmailSendError);
    expect(String((error as Error).message)).not.toContain("re_secret_key");
  });

  it("uses Resend only when both the key and the sender are set", () => {
    expect(
      getMailer({
        RESEND_API_KEY: "re_x",
        EMAIL_FROM: "Sift <a@b.c>",
      } as unknown as NodeJS.ProcessEnv).name,
    ).toBe("resend");
    expect(getMailer({ RESEND_API_KEY: "re_x" } as unknown as NodeJS.ProcessEnv)).toBeInstanceOf(
      LogMailer,
    );
    expect(getMailer({} as unknown as NodeJS.ProcessEnv).name).toBe("log");
  });
});

describe("material fields (SFT-88)", () => {
  it.each([
    "fee.annual_fee",
    "fee.issuance_fee",
    "fee.supplementary_card_fee",
    "fee.fx_markup_pct",
    "fee.cash_advance_fee",
    "fee.late_payment_fee",
    "card_translation.ar.fee_waiver_condition",
    "reward_tier.0.rate",
    "reward_tier.3.cap",
    "card.min_monthly_income",
    "card_translation.en.eligibility",
    "card.sharia_compliant",
    "card.status",
  ])("%s is material", (field) => expect(isMaterial(field)).toBe(true));

  it.each([
    "card_translation.en.benefits_description",
    "card_translation.ar.reward_conditions",
    "card_translation.en.name",
    "card.network",
    "reward_tier.0.min_spend",
    "reward_tier.0.condition",
  ])("%s is not material", (field) => expect(isMaterial(field)).toBe(false));

  it("numbers tiers from 1 for people and keeps prose to its language", () => {
    expect(materialField("reward_tier.2.rate")).toMatchObject({ tier: 2, kind: "rate" });
    expect(materialField("card_translation.ar.eligibility")).toMatchObject({ locale: "ar" });
  });

  it("escapes HTML in values written into emails", () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;",
    );
  });
});
