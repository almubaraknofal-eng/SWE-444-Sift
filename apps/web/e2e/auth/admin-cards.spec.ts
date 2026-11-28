import { test, expect, type Page } from "@playwright/test";
import { PrismaClient } from "@sift/db";
import { hashPassword } from "../../lib/auth/password";
import { randomUUID } from "node:crypto";

// SFT-45: create and edit a card listing through the bilingual admin form.
const url = process.env.SIFT_AUTH_TEST_DATABASE_URL;
if (
  !url ||
  !["localhost", "127.0.0.1"].includes(new URL(url).hostname) ||
  !new URL(url).pathname.endsWith("_auth_spike_test")
)
  throw new Error("Use a disposable localhost *_auth_spike_test database");
const db = new PrismaClient({ datasourceUrl: url });
const password = "River stone lantern meadow!";
const suffix = randomUUID().slice(0, 8);
const adminEmail = `card-form-admin-${suffix}@example.com`;
let bank: { id: string; nameEn: string; official: string };

test.beforeAll(async () => {
  await db.user.create({
    data: { email: adminEmail, passwordHash: await hashPassword(password), role: "admin" },
  });
  const entry = await db.bankEntryUrl.findFirstOrThrow({ include: { bank: true } });
  bank = { id: entry.bankId, nameEn: entry.bank.nameEn, official: entry.url };
});
test.afterAll(async () => {
  const cards = await db.card.findMany({
    where: { normalisedName: { contains: suffix } },
    select: { id: true, sourceId: true },
  });
  await db.card.deleteMany({ where: { id: { in: cards.map((c) => c.id) } } });
  await db.source.deleteMany({ where: { id: { in: cards.map((c) => c.sourceId) } } });
  await db.user.deleteMany({ where: { email: adminEmail } });
  await db.$disconnect();
});

async function signInAsAdmin(page: Page, locale: "ar" | "en") {
  await page.goto(`/${locale}/admin/login`);
  await expect(page.locator("form[data-hydrated=true]")).toBeVisible();
  await page.locator("input[name=email]").fill(adminEmail);
  await page.locator("input[name=password]").fill(password);
  await page.locator("form button:not([type=button])").click();
  await page.waitForURL(new RegExp(`/${locale}/admin$`));
}

const errorOf = (page: Page, id: string) => page.locator(`[id="${id}-error"]`);

test("creating a card needs both languages; tiers can be added, reordered and removed", async ({
  page,
}) => {
  await signInAsAdmin(page, "en");
  await page.goto("/en/admin/cards/new");
  await page.locator("#bankId").selectOption(bank.id);
  await page.locator("#sourceUrl").fill(new URL("/cards/test-" + suffix, bank.official).href);
  await page.locator('[id="text.en.name"]').fill(`Test card ${suffix}`);

  // Three tiers, then move the third to the top and remove the middle one.
  for (const n of [1, 2, 3]) {
    await page.getByRole("button", { name: "Add tier" }).click();
    await page.locator(`[id="tiers.${n - 1}.rate"]`).fill(String(n));
    await page.locator(`[id="tiers.${n - 1}.condition.ar"]`).fill(`شرط ${n}`);
    await page.locator(`[id="tiers.${n - 1}.condition.en"]`).fill(`Condition ${n}`);
  }
  await page.getByRole("button", { name: "Move tier 3 up" }).click();
  await page.getByRole("button", { name: "Move tier 2 up" }).click();
  await page.getByRole("button", { name: "Remove tier 2" }).click();

  // The Arabic name is still empty: the card cannot be saved, and the error is on that field.
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(errorOf(page, "text.ar.name")).toHaveText("This field is required.");
  await expect(page.locator('[id="text.ar.name"]')).toBeFocused();
  expect(await db.card.count({ where: { normalisedName: { contains: suffix } } })).toBe(0);

  await page.locator('[id="text.ar.name"]').fill(`بطاقة تجربة ${suffix}`);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.waitForURL(/\/en\/admin\/cards\?saved=/);
  const card = await db.card.findFirstOrThrow({
    where: { normalisedName: { contains: suffix } },
    include: { rewardTiers: { orderBy: { sortOrder: "asc" } } },
  });
  expect(card.status).toBe("draft");
  expect(card.rewardTiers.map((t) => Number(t.rate))).toEqual([3, 2]);

  // Editing loads the saved tiers in the same order.
  await page.goto(`/en/admin/cards/${card.id}`);
  await expect(page.locator('[id="tiers.0.rate"]')).toHaveValue("3");
  await expect(page.locator('[id="tiers.1.rate"]')).toHaveValue("2");
});

test("errors appear per field, in the administrator's language", async ({ page }) => {
  await signInAsAdmin(page, "ar");
  await page.goto("/ar/admin/cards/new");
  await page.locator('[id="fees.annualFee"]').fill("-10");
  await page.locator('[id="text.en.benefitsDescription"]').fill("Cashback on groceries");
  await page.getByRole("button", { name: "حفظ", exact: true }).click();
  await expect(errorOf(page, "bankId")).toHaveText("هذا الحقل مطلوب.");
  await expect(errorOf(page, "fees.annualFee")).toHaveText(
    "أدخل رقمًا يساوي 0 أو أكثر، أو اتركه فارغًا.",
  );
  await expect(errorOf(page, "text.ar.name")).toHaveText("هذا الحقل مطلوب.");
});

test("publishing is refused without an official source link", async ({ page }) => {
  await signInAsAdmin(page, "en");
  await page.goto("/en/admin/cards/new");
  await page.locator("#bankId").selectOption(bank.id);
  await page.locator("#sourceUrl").fill(`https://not-the-bank.example/cards/${suffix}`);
  await page.locator('[id="text.ar.name"]').fill(`بطاقة نشر ${suffix}`);
  await page.locator('[id="text.en.name"]').fill(`Publish card ${suffix}`);
  await page.getByRole("button", { name: "Save and publish" }).click();
  await expect(errorOf(page, "sourceUrl")).toContainText("can't be published");
  expect(
    await db.card.count({ where: { normalisedName: { contains: `publish card ${suffix}` } } }),
  ).toBe(0);

  // With the bank's official link, the same card publishes.
  await page.locator("#sourceUrl").fill(new URL("/cards/publish-" + suffix, bank.official).href);
  await page.getByRole("button", { name: "Save and publish" }).click();
  await page.waitForURL(/\/en\/admin\/cards\?saved=/);
  const card = await db.card.findFirstOrThrow({
    where: { normalisedName: `publish card ${suffix}` },
  });
  expect(card.status).toBe("published");
  expect(card.verifiedAt).not.toBeNull();
});
