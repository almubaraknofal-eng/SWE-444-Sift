import { test, expect, type Page } from "@playwright/test";
import { PrismaClient } from "@sift/db";
import { hashPassword } from "../../lib/auth/password";
import { randomUUID } from "node:crypto";

// SFT-44: the administrator entry is separate from the public sign-in and fully guarded.
const url = process.env.SIFT_AUTH_TEST_DATABASE_URL;
if (
  !url ||
  !["localhost", "127.0.0.1"].includes(new URL(url).hostname) ||
  !new URL(url).pathname.endsWith("_auth_spike_test")
)
  throw new Error("Use a disposable localhost *_auth_spike_test database");
const db = new PrismaClient({ datasourceUrl: url });
const password = "River stone lantern meadow!";
const suffix = randomUUID();
const userEmail = `admin-entry-user-${suffix}@example.com`;
const adminEmail = `admin-entry-admin-${suffix}@example.com`;

test.beforeAll(async () => {
  const passwordHash = await hashPassword(password);
  await db.user.createMany({
    data: [
      { email: userEmail, passwordHash, role: "user" },
      { email: adminEmail, passwordHash, role: "admin" },
    ],
  });
});
test.afterAll(async () => {
  await db.user.deleteMany({ where: { email: { in: [userEmail, adminEmail] } } });
  await db.$disconnect();
});

async function fillSignIn(page: Page, email: string) {
  await expect(page.locator("form[data-hydrated=true]")).toBeVisible();
  await page.locator("input[name=email]").fill(email);
  await page.locator("input[name=password]").fill(password);
  await page.locator("form button:not([type=button])").click();
}

test("an ordinary user sees no admin navigation and cannot reach any admin route", async ({
  page,
}) => {
  await page.goto("/en/login");
  await fillSignIn(page, userEmail);
  await page.waitForURL(/\/en\/account/);
  await page.goto("/en");
  await expect(page.getByRole("link", { name: "My account" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Administration" })).toHaveCount(0);
  expect((await page.goto("/en/admin"))?.status()).toBe(404);
  expect((await page.request.get("/api/admin/access")).status()).toBe(403);

  // The admin sign-in refuses an ordinary account with the generic credentials error.
  await page.goto("/en/admin/login");
  await fillSignIn(page, userEmail);
  await expect(page.getByText("Email or password is incorrect.")).toBeVisible();
  expect((await page.goto("/en/admin"))?.status()).toBe(404);
});

test("a visitor who is not signed in is sent to the admin sign-in", async ({ page }) => {
  await page.goto("/ar/admin");
  await expect(page).toHaveURL(/\/ar\/admin\/login$/);
  expect((await page.request.get("/api/admin/access")).status()).toBe(403);
});

test("an administrator reaches a clearly separate admin area", async ({ page }) => {
  await page.goto("/ar/admin/login");
  await fillSignIn(page, adminEmail);
  await page.waitForURL(/\/ar\/admin$/);
  await expect(page.getByRole("heading", { level: 1, name: "الإدارة" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "تنقّل الإدارة" })).toBeVisible();
  expect((await page.request.get("/api/admin/access")).status()).toBe(200);

  // On the public site, only an administrator gets the link back to the admin area.
  await page.goto("/ar");
  await expect(page.getByRole("link", { name: "الإدارة" })).toBeVisible();
});
