/**
 * Pending request → reviewed card → published card, against a real database (SFT-64/65/67).
 * Runs only with SIFT_TEST_DATABASE=1 against an isolated, disposable database (CI's postgres:16
 * service, or a local PGlite). Everything it creates is deleted afterwards.
 */
import { randomUUID } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import {
  completeCrawlWithWithdrawalGuard,
  finishCrawlRun,
  prisma,
  recordExtraction,
  rejectPendingRequest,
  saveReviewProgress,
  startCrawlRun,
  type ExtractionRequestDetail,
} from "@sift/db";
import { parseCardForm, pendingPayload, reviewKeys, validateExtraction } from "@sift/schema";
import { assertIsolatedTestDatabase } from "../../../../packages/db/prisma/synthetic-catalogue";
import { findPublishedCardsForList } from "../../../../packages/db/src/catalogue";
import RequestsPage from "@/app/[locale]/admin/(area)/requests/page";
import ReviewRequestPage from "@/app/[locale]/admin/(area)/requests/[requestId]/page";
import {
  approvePendingRequest,
  cardFormForRequest,
  findPendingRequest,
  reviewFromForm,
} from "./requests";

const { auth } = vi.hoisted(() => ({ auth: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({ auth }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  redirect: (url: string) => {
    throw new Error(url);
  },
}));

const enabled = process.env.SIFT_TEST_DATABASE === "1";
const tag = randomUUID().slice(0, 8);
const host = `https://review-${tag}.example`;
let bankId = "";
let userId = "";

const draft = {
  language: "en",
  isCardPage: true,
  name: `Review Gold ${tag}`,
  bankName: "Review Bank",
  network: "visa",
  rewardType: "cashback",
  shariaCompliant: true,
  minMonthlyIncome: 5000,
  fees: {
    annualFee: 250,
    issuanceFee: 0,
    supplementaryCardFee: null,
    fxMarkupPct: 2.5,
    cashAdvanceFee: null,
    latePaymentFee: 100,
  },
  feeWaiverCondition: null,
  rewardTiers: [
    {
      rewardType: "cashback",
      spendingCategory: "general",
      rate: 1,
      rateUnit: "percent",
      cap: null,
      capPeriod: null,
      minSpend: null,
      condition: "On all purchases",
    },
  ],
  eligibility: null,
  benefitsDescription: null,
  rewardConditions: null,
};

async function queue(path: string, raw: string): Promise<ExtractionRequestDetail> {
  const validation = validateExtraction(raw);
  const result = await recordExtraction({
    bankId,
    crawlRunId: null,
    url: `${host}${path}`,
    pageContent: raw,
    payload: pendingPayload({
      extractor: "test",
      language: "en",
      extractedAt: new Date(),
      raw,
      validation,
      pageText: "Review Gold — annual fee SAR 250",
    }),
    validationErrors: validation.ok ? null : validation.errors,
  });
  if (!result.recorded) throw new Error("not recorded");
  const request = await findPendingRequest(result.id);
  if (!request || request.kind === "withdrawal") throw new Error("extraction request not found");
  return request;
}

/** The administrator's finished form: Arabic text written by hand, as the form requires. */
function finish(request: ExtractionRequestDetail) {
  const input = cardFormForRequest(request);
  input.text.ar.name = "بطاقة المراجعة الذهبية";
  input.tiers.forEach((tier) => (tier.condition.ar = "على جميع المشتريات"));
  const parsed = parseCardForm(input);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
  return parsed.values;
}

describe.skipIf(!enabled)("approving pending requests", () => {
  beforeAll(async () => {
    assertIsolatedTestDatabase();
    const bank = await prisma.bank.create({
      data: {
        slug: `review-${tag}`,
        nameAr: "بنك المراجعة",
        nameEn: `Review Bank ${tag}`,
        homepageUrl: `${host}/`,
        entryUrls: { create: { url: `${host}/` } },
      },
    });
    bankId = bank.id;
    userId = (
      await prisma.user.create({
        data: { email: `admin-${tag}@example.com`, role: "admin", passwordHash: "x" },
      })
    ).id;
  });
  afterAll(async () => {
    if (!bankId) return;
    await prisma.pendingRequest.deleteMany({ where: { bankId } });
    await prisma.card.deleteMany({ where: { bankId } });
    await prisma.source.deleteMany({ where: { bankId } });
    await prisma.crawlRun.deleteMany({ where: { bankId } });
    await prisma.bank.delete({ where: { id: bankId } });
    await prisma.user.delete({ where: { id: userId } });
  });

  it("is invisible to the public until approved and published, then carries its source", async () => {
    const request = await queue("/cards/gold", JSON.stringify(draft));
    expect(request.status).toBe("pending");
    const visible = async () =>
      (await findPublishedCardsForList("en", { bankId })).map((c) => c.id);
    expect(await visible()).toEqual([]);

    // Field review: accept everything except the late fee, edit the annual fee.
    const form = new FormData();
    for (const key of [
      "name",
      "network",
      "rewardType",
      "shariaCompliant",
      "minMonthlyIncome",
      "fees.issuanceFee",
      "fees.fxMarkupPct",
      "rewardTiers.0",
    ])
      form.set(`decision:${key}`, "accept");
    form.set("decision:fees.annualFee", "edit");
    form.set("value:fees.annualFee", "200");
    form.set("decision:fees.latePaymentFee", "reject");
    const review = reviewFromForm(form);
    expect(review).not.toBeNull();
    await prisma.pendingRequest.update({
      where: { id: request.id },
      data: { payload: { ...request.payload, review } },
    });

    const reviewed = await findPendingRequest(request.id);
    if (!reviewed || reviewed.kind === "withdrawal") throw new Error("extraction request vanished");
    const before = Date.now();
    const result = await approvePendingRequest(reviewed, finish(reviewed), { userId }, true);
    expect(result.ok).toBe(true);
    if (!result.ok || !("cardId" in result)) return;

    const card = await prisma.card.findUniqueOrThrow({
      where: { id: result.cardId },
      include: { fee: true, source: true },
    });
    expect(card.status).toBe("published");
    expect(card.source.url).toBe(`${host}/cards/gold`);
    expect(card.sourceId).toBe(reviewed.source.id);
    expect(card.fee?.annualFee?.toString()).toBe("200");
    expect(card.fee?.latePaymentFee).toBeNull();
    const stored = await findPendingRequest(request.id);
    expect(stored?.status).toBe("approved");
    expect(stored?.cardId).toBe(card.id);
    // The verification date is the approval time.
    expect(card.verifiedAt?.getTime()).toBe(stored?.reviewedAt?.getTime());
    expect(card.verifiedAt?.getTime() ?? 0).toBeGreaterThanOrEqual(before - 1000);
    expect(await visible()).toEqual([card.id]);

    const change = await queue("/cards/gold?utm_source=recrawl", JSON.stringify(draft));
    expect(change.kind).toBe("field_change");
    expect(change.cardId).toBe(card.id);
    expect(await approvePendingRequest(change, finish(reviewed), { userId }, true)).toEqual({
      ok: false,
      refused: "closed",
    });
    expect(await visible()).toEqual([card.id]);
    expect((await findPendingRequest(change.id))?.status).toBe("pending");

    // Approving again is refused; nothing is duplicated.
    if (!stored) throw new Error("request vanished");
    expect(await approvePendingRequest(stored, finish(reviewed), { userId }, true)).toEqual({
      ok: false,
      refused: "closed",
    });
  });

  it("refuses to publish a request without a source URL", async () => {
    const request = await queue(
      "/cards/silver",
      JSON.stringify({ ...draft, name: `Silver ${tag}` }),
    );
    // Even fully reviewed and valid, it is refused without its source page.
    const review = Object.fromEntries(
      reviewKeys(draft).map((key) => [key, { decision: "accept" as const }]),
    );
    const values = finish({ ...request, payload: { ...request.payload, review } });
    const result = await approvePendingRequest(
      { ...request, source: { ...request.source, url: "" } },
      values,
      { userId },
      true,
    );
    expect(result).toEqual({ ok: false, refused: "noSource" });
    expect((await findPendingRequest(request.id))?.status).toBe("pending");
  });

  it("pre-fills the manual form from a failed extraction, then approves it the same way", async () => {
    const broken = {
      ...draft,
      name: `Platinum ${tag}`,
      rewardTiers: [{ ...draft.rewardTiers[0], rate: "1%" }],
    };
    const request = await queue("/cards/platinum", JSON.stringify(broken));
    expect(request.status).toBe("failed_validation");
    const input = cardFormForRequest(request);
    expect(input.text.en.name).toBe(`Platinum ${tag}`);
    expect(input.fees.annualFee).toBe("250");
    expect(input.tiers).toEqual([]);
    const result = await approvePendingRequest(request, finish(request), { userId }, false);
    expect(result.ok).toBe(true);
    expect((await findPendingRequest(request.id))?.status).toBe("approved");
  });

  it("opens a generated withdrawal from the existing admin queue with its crawl evidence", async () => {
    const canonicalUrl = `${host}/cards/withdrawal-fixture`;
    const lastSeenAt = new Date("2026-12-01T07:00:00.000Z");
    const source = await prisma.source.create({
      data: { bankId, url: canonicalUrl, fetchedAt: lastSeenAt, sourceType: "html" },
    });
    const card = await prisma.card.create({
      data: {
        bankId,
        sourceId: source.id,
        canonicalUrl,
        normalisedName: "Withdrawal fixture",
        status: "published",
        rewardType: "cashback",
        publishedAt: lastSeenAt,
        verifiedAt: lastSeenAt,
        lastSeenAt,
        consecutiveAbsences: 2,
        translations: {
          create: [
            { locale: "en", name: "Withdrawal fixture" },
            { locale: "ar", name: "بطاقة اختبار السحب" },
          ],
        },
      },
    });
    const stats = {
      pagesFetched: 2,
      candidatesFound: 2,
      cardsFound: 2,
      requestsCreated: 0,
      errors: [],
    };
    const baseline = await startCrawlRun(bankId, "scheduled", { now: lastSeenAt });
    if (!baseline.started) throw new Error("baseline did not start");
    await finishCrawlRun(baseline.runId, { ...stats, status: "succeeded", now: lastSeenAt });
    const runAt = new Date("2026-12-05T08:00:00.000Z");
    const run = await startCrawlRun(bankId, "scheduled", { now: runAt });
    if (!run.started) throw new Error("crawl did not start");
    await completeCrawlWithWithdrawalGuard(
      run.runId,
      { ...stats, now: runAt },
      {
        foundUrls: [`${host}/cards/a`, `${host}/cards/b`],
        uncertainUrls: [],
        coversUrl: (url) => url === canonicalUrl,
      },
    );
    const saved = await prisma.pendingRequest.findFirstOrThrow({
      where: { kind: "withdrawal", cardId: card.id },
    });
    const request = await findPendingRequest(saved.id);
    expect(request?.kind).toBe("withdrawal");
    expect(request?.payload).toEqual({
      version: 1,
      lastSeenAt: lastSeenAt.toISOString(),
      consecutiveAbsences: 3,
    });
    expect(request?.crawlRun?.id).toBe(run.runId);
    expect(await saveReviewProgress(saved.id, {})).toBe(false);
    expect(await rejectPendingRequest(saved.id, { userId, reason: "Legacy action" })).toBe(false);

    auth.mockResolvedValue({ user: { id: userId, role: "admin" } });
    const queue = renderToStaticMarkup(
      await RequestsPage({
        params: Promise.resolve({ locale: "en" }),
        searchParams: Promise.resolve({ bank: bankId }),
      }),
    );
    expect(queue).toContain("Withdrawal request");
    expect(queue).toContain(`href="/en/admin/requests/${saved.id}"`);
    const view = (locale: string) =>
      ReviewRequestPage({
        params: Promise.resolve({ locale, requestId: saved.id }),
        searchParams: Promise.resolve({}),
      });
    const detail = renderToStaticMarkup(await view("ar"));
    expect(detail).toContain("بطاقة اختبار السحب");
    expect(detail).toContain("<dd>3</dd>");
    expect(detail).toContain(lastSeenAt.toISOString());
    expect(detail).toContain(`href="/ar/admin/crawl-runs/${run.runId}"`);
    expect(detail).not.toContain("<form");
    auth.mockResolvedValue({ user: { id: "reader", role: "user" } });
    await expect(view("en")).rejects.toThrow("NOT_FOUND");
  });
});
