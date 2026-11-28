import { test, expect, type Page } from "@playwright/test";
import { PrismaClient } from "@sift/db";
import { hashPassword } from "../../lib/auth/password";
import { randomUUID } from "node:crypto";

// SFT-46: publish and archive card listings.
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
const adminEmail = `status-admin-${suffix}@example.com`;
const name = `Lifecycle card ${suffix}`;
let cardId = "";
let sourceId = "";

test.beforeAll(async () => {
  await db.user.create({
    data: { email: adminEmail, passwordHash: await hashPassword(password), role: "admin" },
  });
  // A draft card on a bank's registered official site, with both names.
  const entry = await db.bankEntryUrl.findFirstOrThrow();
  const link = new URL(`/cards/lifecycle-${suffix}`, entry.url).href;
  const source = await db.source.create({
    data: { bankId: entry.bankId, url: link, sourceType: "html", fetchedAt: new Date() },
  });
  sourceId = source.id;
  const card = await db.card.create({
    data: {
      bankId: entry.bankId,
      canonicalUrl: link,
      normalisedName: name.toLowerCase(),
      rewardType: "cashback",
      sourceId: source.id,
      translations: {
        create: [
          { locale: "en", name },
          { locale: "ar", name: `بطاقة دورة ${suffix}` },
        ],
      },
    },
  });
  cardId = card.id;
});
test.afterAll(async () => {
  await db.card.deleteMany({ where: { id: cardId } });
  await db.source.deleteMany({ where: { id: sourceId } });
  await db.user.deleteMany({ where: { email: adminEmail } });
  await db.$disconnect();
});

async function signInAsAdmin(page: Page) {
  await page.goto("/en/admin/login");
  await expect(page.locator("form[data-hydrated=true]")).toBeVisible();
  await page.locator("input[name=email]").fill(adminEmail);
  await page.locator("input[name=password]").fill(password);
  await page.locator("form button:not([type=button])").click();
  await page.waitForURL(/\/en\/admin$/);
}

/** Whether a visitor sees the card's page (a hidden card shows "Page not found"). */
async function detailVisible(page: Page) {
  await page.goto(`/en/cards/${cardId}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  return (await page.getByRole("heading", { name: "Page not found" }).count()) === 0;
}

/** Whether the public catalogue lists the card when searching for its name. */
async function publicSearchHas(page: Page) {
  await page.goto(`/en?q=${encodeURIComponent(name)}`);
  return (await page.getByText(name, { exact: true }).count()) > 0;
}

test("publish, archive and restore a card", async ({ page, browser }) => {
  const visitor = await browser.newPage();
  expect(await detailVisible(visitor)).toBe(false);
  await signInAsAdmin(page);

  // Draft → published: it appears publicly, with a verification date.
  await page.goto("/en/admin/cards");
  await page.getByRole("button", { name: `Publish: ${name}` }).click();
  await expect(page.getByRole("status")).toContainText("Card published.");
  expect((await db.card.findUniqueOrThrow({ where: { id: cardId } })).verifiedAt).not.toBeNull();
  expect(await publicSearchHas(visitor)).toBe(true);
  expect(await detailVisible(visitor)).toBe(true);

  // Published → archived: gone from the catalogue and its search, and from the detail page.
  await page.getByRole("button", { name: `Archive: ${name}` }).click();
  await expect(page.getByRole("status")).toContainText("Card archived.");
  expect(await publicSearchHas(visitor)).toBe(false);
  expect(await detailVisible(visitor)).toBe(false);

  // Still on the admin list as Archived, and it can be restored.
  const row = page.locator("li", { hasText: name });
  await expect(row.getByText("Archived", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: `Restore as draft: ${name}` }).click();
  await expect(page.getByRole("status")).toContainText("restored as a draft");
  await expect(row.getByText("Draft", { exact: true })).toBeVisible();
  expect((await db.card.findUniqueOrThrow({ where: { id: cardId } })).status).toBe("draft");
  await visitor.close();
});
