import "server-only";
import { prisma, type Locale } from "@sift/db";
import { bankDomainOf, type BankFormErrors, type BankFormValues } from "@sift/schema";

const bankSelect = {
  id: true,
  slug: true,
  nameAr: true,
  nameEn: true,
  crawlCadenceDays: true,
  entryUrls: { orderBy: { createdAt: "asc" }, select: { url: true, locale: true } },
  // The last SUCCESSFUL crawl: a failed or guarded run does not count.
  crawlRuns: {
    where: { status: "succeeded" },
    orderBy: { finishedAt: "desc" },
    take: 1,
    select: { finishedAt: true, startedAt: true },
  },
} as const;

type BankRow = Awaited<ReturnType<typeof findBanks>>[number];

function findBanks(where: { id?: string } = {}) {
  return prisma.bank.findMany({ where, orderBy: { nameEn: "asc" }, select: bankSelect });
}

function toView(row: BankRow, locale: Locale) {
  const run = row.crawlRuns[0];
  return {
    id: row.id,
    name: locale === "ar" ? row.nameAr : row.nameEn,
    nameAr: row.nameAr,
    nameEn: row.nameEn,
    crawlCadenceDays: row.crawlCadenceDays,
    sites: row.entryUrls,
    lastSuccessfulCrawl: run ? (run.finishedAt ?? run.startedAt) : null,
  };
}

export type AdminBankView = ReturnType<typeof toView>;

/** Every registered bank, with its sites, crawl cadence and last successful crawl. */
export async function listBanksForAdmin(locale: Locale) {
  return (await findBanks()).map((row) => toView(row, locale));
}

export async function getBankForAdmin(id: string, locale: Locale) {
  const [row] = await findBanks({ id });
  return row ? toView(row, locale) : null;
}

/** A bank that already has a site on one of these domains ("www." ignored), if any. */
export async function findBankWithDomain(siteUrls: string[]) {
  const domains = new Set(siteUrls.map(bankDomainOf));
  const entries = await prisma.bankEntryUrl.findMany({
    select: { url: true, bank: { select: { id: true, nameAr: true, nameEn: true } } },
  });
  const match = entries.find((entry) => {
    try {
      return domains.has(bankDomainOf(entry.url));
    } catch {
      return false;
    }
  });
  return match?.bank ?? null;
}

function slugify(name: string) {
  const slug = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return slug || "bank";
}

async function uniqueSlug(name: string) {
  const base = slugify(name);
  const taken = new Set(
    (
      await prisma.bank.findMany({ where: { slug: { startsWith: base } }, select: { slug: true } })
    ).map((b) => b.slug),
  );
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

export type CreateBankResult =
  | { ok: true; bankId: string }
  | {
      ok: false;
      errors: BankFormErrors;
      existing?: { id: string; nameAr: string; nameEn: string };
    };

/**
 * Register a bank and its official sites (SFT-48). If any of the sites is on a domain another
 * bank already uses, nothing is created: the administrator is warned and pointed to that bank.
 */
export async function createBank(values: BankFormValues): Promise<CreateBankResult> {
  const sites = [
    values.siteUrlAr ? { url: values.siteUrlAr, locale: "ar" as const } : null,
    values.siteUrlEn ? { url: values.siteUrlEn, locale: "en" as const } : null,
  ].filter((site) => site !== null);

  const existing = await findBankWithDomain(sites.map((s) => s.url));
  if (existing) {
    const errors: BankFormErrors = {};
    for (const site of sites)
      if (site.locale === "ar") errors.siteUrlAr = "duplicateDomain";
      else errors.siteUrlEn = "duplicateDomain";
    return { ok: false, errors, existing };
  }

  const homepage = sites.find((s) => s.locale === "en") ?? sites[0];
  if (!homepage) return { ok: false, errors: { siteUrlAr: "oneSiteRequired" } };
  const bank = await prisma.bank.create({
    data: {
      slug: await uniqueSlug(values.nameEn),
      nameAr: values.nameAr,
      nameEn: values.nameEn,
      homepageUrl: `${new URL(homepage.url).origin}/`,
      crawlCadenceDays: values.crawlCadenceDays,
      // The same URL for both languages is stored once (bank_id + url is unique).
      entryUrls: {
        create: sites.filter((site, i) => sites.findIndex((other) => other.url === site.url) === i),
      },
    },
  });
  return { ok: true, bankId: bank.id };
}
