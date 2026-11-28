import { test, expect, type Page } from "@playwright/test";
import { PrismaClient } from "@sift/db";
import { hashPassword } from "../../lib/auth/password";
import { randomUUID } from "node:crypto";

// SFT-48: register a supported bank by its official URLs.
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
const adminEmail = `bank-admin-${suffix}@example.com`;
const domain = `bank-${suffix}.example`;

test.beforeAll(async () => {
  await db.user.create({
    data: { email: adminEmail, passwordHash: await hashPassword(password), role: "admin" },
  });
});
test.afterAll(async () => {
  const banks = await db.bank.findMany({ where: { nameEn: { contains: suffix } } });
  await db.crawlRun.deleteMany({ where: { bankId: { in: banks.map((b) => b.id) } } });
  await db.bank.deleteMany({ where: { id: { in: banks.map((b) => b.id) } } });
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

test("register a bank by one site, see it normalised, its cadence and last crawl; no duplicates", async ({
  page,
}) => {
  await signInAsAdmin(page, "en");

  // Neither site given: refused.
  await page.goto("/en/admin/banks/new");
  await page.locator("#nameAr").fill(`بنك ${suffix}`);
  await page.locator("#nameEn").fill(`Bank ${suffix}`);
  await page.getByRole("button", { name: "Register bank" }).click();
  await expect(page.locator("#siteUrlAr-error")).toHaveText(
    "Give at least one official site: Arabic, English or both.",
  );

  // The Arabic site may be left empty. The English URL is normalised before it is stored.
  await page.locator("#siteUrlEn").fill(`HTTPS://WWW.${domain.toUpperCase()}:443/En/?utm=ad#top`);
  await page.locator("#crawlCadenceDays").fill("14");
  await page.getByRole("button", { name: "Register bank" }).click();
  await page.waitForURL(/\/en\/admin\/banks\/[^/]+\?registered=1$/);
  await expect(page.getByRole("status")).toHaveText("Bank registered.");
  await expect(page.getByText(`https://www.${domain}/En`, { exact: true })).toBeVisible();
  await expect(page.getByText("English site", { exact: true })).toBeVisible();
  await expect(page.getByText("Every 14 days")).toBeVisible();
  await expect(page.getByText("Not crawled successfully yet")).toBeVisible();
  const bank = await db.bank.findFirstOrThrow({
    where: { nameEn: `Bank ${suffix}` },
    include: { entryUrls: true },
  });
  expect(bank.entryUrls.map((e) => [e.url, e.locale])).toEqual([
    [`https://www.${domain}/En`, "en"],
  ]);

  // A successful crawl shows as the last successful crawl; a later failed one does not.
  await db.crawlRun.createMany({
    data: [
      {
        bankId: bank.id,
        trigger: "manual",
        status: "succeeded",
        startedAt: new Date("2026-11-20T08:00:00Z"),
        finishedAt: new Date("2026-11-20T08:05:00Z"),
      },
      {
        bankId: bank.id,
        trigger: "scheduled",
        status: "failed",
        startedAt: new Date("2026-11-25T08:00:00Z"),
        finishedAt: new Date("2026-11-25T08:01:00Z"),
      },
    ],
  });
  await page.reload();
  await expect(page.getByText("November 20, 2026")).toBeVisible();

  // The same domain again (without www., as the Arabic site): warned, nothing created.
  await page.goto("/en/admin/banks/new");
  await page.locator("#nameAr").fill(`بنك مكرر ${suffix}`);
  await page.locator("#nameEn").fill(`Duplicate bank ${suffix}`);
  await page.locator("#siteUrlAr").fill(`https://${domain}/ar`);
  await page.getByRole("button", { name: "Register bank" }).click();
  await expect(page.locator("#siteUrlAr-error")).toContainText("already registered");
  await expect(
    page.getByRole("link", { name: `Open the bank that already uses this domain: Bank ${suffix}` }),
  ).toBeVisible();
  await expect(page.locator("#nameEn")).toHaveValue(`Duplicate bank ${suffix}`);
  expect(await db.bank.count({ where: { nameEn: `Duplicate bank ${suffix}` } })).toBe(0);
});

test("the bank form shows its errors in Arabic", async ({ page }) => {
  await signInAsAdmin(page, "ar");
  await page.goto("/ar/admin/banks/new");
  await page.locator("#siteUrlEn").fill("http://insecure.example");
  await page.getByRole("button", { name: "تسجيل البنك" }).click();
  await expect(page.locator("#nameAr-error")).toHaveText("هذا الحقل مطلوب.");
  await expect(page.locator("#siteUrlEn-error")).toHaveText(
    "استخدم العنوان الآمن للبنك الذي يبدأ بـ https://.",
  );
});
