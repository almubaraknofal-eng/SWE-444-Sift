import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { PrismaClient, recordExtraction } from "@sift/db";
import { hashPassword } from "../../lib/auth/password";
import { pendingPayload, validateExtraction } from "@sift/schema";
import { readPublishedDraft } from "../../../../packages/db/src/published-draft";
import { seedCard } from "../../lib/email/test-database";
const url = process.env.SIFT_AUTH_TEST_DATABASE_URL;
if (
  !url ||
  !["localhost", "127.0.0.1"].includes(new URL(url).hostname) ||
  !new URL(url).pathname.endsWith("_auth_spike_test")
)
  throw new Error("Use a disposable localhost *_auth_spike_test database");
const db = new PrismaClient({ datasourceUrl: url });
const tag = randomUUID();
const email = `sft72-${tag}@example.com`;
const password = "Review river stone lantern!";
const ids: string[] = [];
const browserErrors = new WeakMap<
  Page,
  { consoleErrors: string[]; uncaughtExceptions: string[] }
>();
test.beforeEach(async ({ page }) => {
  const errors = { consoleErrors: [] as string[], uncaughtExceptions: [] as string[] };
  browserErrors.set(page, errors);
  page.on("console", (message) => {
    if (message.type() === "error") errors.consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => errors.uncaughtExceptions.push(error.stack ?? error.message));
});
test.afterEach(async ({ page }, testInfo) => {
  const errors = must(browserErrors.get(page));
  await testInfo.attach("browser-errors", {
    body: JSON.stringify(errors, null, 2),
    contentType: "application/json",
  });
  expect(errors.consoleErrors, "browser console errors").toEqual([]);
  expect(errors.uncaughtExceptions, "uncaught browser exceptions").toEqual([]);
});
test.beforeAll(async () => {
  await db.user.create({
    data: { email, passwordHash: await hashPassword(password), role: "admin" },
  });
});
test.afterAll(async () => {
  await db.cardChange.deleteMany({ where: { cardId: { in: ids } } });
  await db.pendingRequest.deleteMany({ where: { cardId: { in: ids } } });
  await db.card.deleteMany({ where: { id: { in: ids } } });
  await db.user.deleteMany({ where: { email } });
  await db.$disconnect();
});
async function fixture(withTiers = false) {
  const card = await seedCard(db, {
    slug: randomUUID(),
    nameEn: "Browser review",
    nameAr: "مراجعة البطاقة",
  });
  ids.push(card.id);
  const draft = await readPublishedDraft(db, card.id, "en");
  draft.fees.annualFee = 475;
  draft.minMonthlyIncome = 8888;
  if (withTiers)
    draft.rewardTiers = [{ ...must(draft.rewardTiers[0]), spendingCategory: "dining", rate: 5 }];
  const raw = JSON.stringify(draft);
  const result = await recordExtraction(
    {
      bankId: card.bankId,
      crawlRunId: null,
      url: card.canonicalUrl,
      pageContent: "browser-source-v1",
      payload: pendingPayload({
        extractor: "fixture",
        language: "en",
        extractedAt: new Date(),
        raw,
        validation: validateExtraction(raw),
        pageText: "Fixture card terms",
      }),
      validationErrors: null,
    },
    db,
  );
  if (!result.recorded) throw new Error("No fixture request");
  return { card, id: result.id };
}
async function signIn(page: Page) {
  await page.goto("/en/admin/login");
  await expect(page.locator("form[data-hydrated=true]")).toBeVisible();
  await page.locator("input[name=email]").fill(email);
  await page.locator("input[name=password]").fill(password);
  await page.locator("form button:not([type=button])").click();
  await page.waitForURL("**/en/admin");
}
test("English: queue routing, side-by-side diff, save/resume and independent decisions update the public card", async ({
  page,
}) => {
  const f = await fixture();
  await signIn(page);
  await page.getByRole("link", { name: "Change reviews", exact: true }).click();
  await page.locator(`a[href="/en/admin/changes/${f.id}"]`).click();
  // The shared request route must preserve SFT-72 routing beside withdrawal review.
  await page.goto(`/en/admin/requests/${f.id}`);
  await expect(page).toHaveURL(new RegExp(`/admin/changes/${f.id}$`));
  await expect(page.locator("[data-field]")).toHaveCount(2);
  const fee = page.locator('[data-field="fees.annualFee"]');
  await expect(fee.locator('[data-value="current"]')).toHaveText("300");
  await expect(fee.locator('[data-value="proposed"]')).toHaveText("475");
  await fee.locator('input[value="accepted"]').check();
  await page.getByRole("button", { name: "Save progress", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText("Review progress saved.");
  // The refreshed token also supports applying without a page reload.
  await page.locator('[data-field="minMonthlyIncome"] input[value="rejected"]').check();
  await page.getByRole("button", { name: "Apply decisions", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText(
    "Accepted changes applied. Verification date refreshed.",
  );
  const after = await db.card.findUniqueOrThrow({
    where: { id: f.card.id },
    include: { fee: true },
  });
  expect(after.fee?.annualFee?.toNumber()).toBe(475);
  expect(after.minMonthlyIncome).toBe(null);
  expect(must(after.verifiedAt).getTime()).toBeGreaterThan(must(f.card.verifiedAt).getTime());
  await page.goto(`/en/cards/${f.card.id}`);
  await expect(page.locator("time")).toHaveAttribute(
    "datetime",
    must(after.verifiedAt).toISOString(),
  );
  await expect(page.locator("article")).toContainText("475");
  await expect(page.locator("article")).not.toContainText("8,888");
});
test("Arabic: resume saved decisions and reject all without touching the public card", async ({
  page,
}) => {
  const f = await fixture();
  await signIn(page);
  await page.goto(`/ar/admin/changes/${f.id}`);
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  for (const field of await page.locator("[data-field]").all())
    await field.locator('input[value="rejected"]').check();
  await page.locator('button[value="save"]').click();
  await expect(page.getByRole("status")).toBeVisible();
  await page.reload();
  await expect(page.locator('input[value="rejected"]:checked')).toHaveCount(2);
  await page.locator('button[value="apply"]').click();
  await expect(page.getByRole("status")).toBeVisible();
  const after = await db.card.findUniqueOrThrow({ where: { id: f.card.id } });
  expect(after.verifiedAt).toEqual(f.card.verifiedAt);
  expect(after.updatedAt).toEqual(f.card.updatedAt);
  await page.goto(`/ar/cards/${f.card.id}`);
  await expect(page.locator("time")).toHaveAttribute(
    "datetime",
    must(f.card.verifiedAt).toISOString(),
  );
});
test("signed-out visitors cannot access change review", async ({ page }) => {
  await page.goto("/en/admin/changes");
  await expect(page).toHaveURL(/\/en\/admin\/login$/);
});
test("reward tier additions and removals have independent controls and readable values", async ({
  page,
}) => {
  const f = await fixture(true);
  await signIn(page);
  await page.goto(`/en/admin/changes/${f.id}`);
  const added = page.locator('[data-field="rewardTiers[dining/cashback/percent]"]');
  const removed = page.locator('[data-field="rewardTiers[general/cashback/percent]"]');
  await expect(added.locator('[data-value="proposed"]')).toContainText("Dining");
  await expect(removed.locator('[data-value="proposed"]')).toHaveText("Not published");
  for (const field of await page.locator("[data-field]").all())
    await field.locator('input[value="rejected"]').check();
  await added.locator('input[value="accepted"]').check();
  await page.locator('button[value="apply"]').click();
  await expect(page.getByRole("status")).toHaveText(
    "Accepted changes applied. Verification date refreshed.",
  );
  const tiers = await db.rewardTier.findMany({ where: { cardId: f.card.id } });
  expect(tiers.map((t) => t.spendingCategory).sort()).toEqual(["dining", "general"]);
  await page.goto(`/en/cards/${f.card.id}`);
  await expect(page.locator("article")).toContainText("Dining");
});

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Required fixture value missing");
  return value;
}
