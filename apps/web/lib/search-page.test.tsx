import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseFilters, toCatalogueFilters } from "./filters";

const db = vi.hoisted(() => ({
  countCatalogueCards: vi.fn(),
  countUnknownValueCards: vi.fn(),
  findCatalogueCards: vi.fn(),
}));
vi.mock("@/lib/selection-state", () => ({
  loadSelectionState: async () => ({ compared: [], signedIn: false, savedIds: new Set() }),
}));
vi.mock("@/app/[locale]/compare/actions", () => ({ updateComparison: async () => {} }));
vi.mock("@/app/[locale]/shortlist/actions", () => ({ updateShortlist: async () => {} }));
vi.mock("@sift/db", () => db);
vi.mock("@/components/LocaleSwitch", () => ({ LocaleSwitch: () => null }));
import HomePage from "../app/[locale]/page";

const bank = {
  nameEn: "Riyad Bank",
  nameAr: "بنك الرِّيَاض",
  entryUrls: [{ url: "https://bank.example/" }],
};
const rows = Array.from({ length: 8 }, (_, i) => ({
  id: `card-${i}`,
  bank,
  source: { url: `https://bank.example/cards/${i}` },
  verifiedAt: new Date("2026-10-21T09:00:00Z"),
  translations: [{ name: `Gold ${i}` }],
  rewardType: "cashback" as const,
  fee: { annualFee: String(80 - i * 10) },
  rewardTiers: [
    {
      spendingCategory: "general",
      rate: String(i + 1),
      rateUnit: "percent" as const,
      minSpend: null,
    },
  ],
}));

/** The database's answer: the total, and one LIMIT/OFFSET page of `matches` in their order. */
function serve(matches: typeof rows) {
  db.countCatalogueCards.mockResolvedValue(matches.length);
  db.findCatalogueCards.mockImplementation(
    async (_l: unknown, _f: unknown, _s: unknown, w: { offset: number; limit: number }) =>
      matches.slice(w.offset, w.offset + w.limit),
  );
}

describe("catalogue search page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    serve(rows);
    db.countUnknownValueCards.mockResolvedValue(0);
  });

  it.each([
    ["en", "default"],
    ["en", "fee"],
    ["en", "rate"],
    ["ar", "default"],
    ["ar", "fee"],
    ["ar", "rate"],
  ] as const)(
    "hands search, filters, %s sort and the page to the database and keeps search in page links (%s)",
    async (locale, sort) => {
      const query = {
        q: "الرياض",
        reward: "cashback",
        feeMax: "100",
        income: "10000",
        sharia: "1",
        sort,
        page: "2",
      };
      const html = renderToStaticMarkup(
        await HomePage({
          params: Promise.resolve({ locale }),
          searchParams: Promise.resolve(query),
        }),
      );
      const filters = toCatalogueFilters(parseFilters(query));
      expect(filters.search).toBe("الرياض");
      // Search, sort and the second six-card page are all the database's job.
      expect(db.findCatalogueCards).toHaveBeenCalledTimes(1);
      expect(db.findCatalogueCards).toHaveBeenCalledWith(
        locale,
        filters,
        sort,
        { offset: 6, limit: 6 },
        undefined,
      );
      expect(db.countCatalogueCards).toHaveBeenCalledWith(locale, filters, undefined);
      // The unknown-value notes count only cards that match the same search.
      expect(db.countUnknownValueCards).toHaveBeenCalledTimes(3);
      for (const [counted] of db.countUnknownValueCards.mock.calls) {
        expect(counted).toEqual(filters);
      }
      // The page shows the database's page 2, in the database's order.
      expect(html).toContain("Gold 6");
      expect(html).toContain("Gold 7");
      expect(html).not.toContain("Gold 0");
      expect(html.indexOf("Gold 6")).toBeLessThan(html.indexOf("Gold 7"));
      expect(html).toContain(`href="https://bank.example/cards/6"`);
      expect(html.match(/datetime="2026-10-21T09:00:00.000Z"/gi)).toHaveLength(2);
      expect(html).toContain("q=%D8%A7%D9%84%D8%B1%D9%8A%D8%A7%D8%B6");
    },
  );

  it.each(["", "  ", String.fromCodePoint(0x064e, 0x0651)])(
    "sends a blank query as no search: %s",
    async (q) => {
      await HomePage({
        params: Promise.resolve({ locale: "en" }),
        searchParams: Promise.resolve({ q }),
      });
      expect(db.findCatalogueCards).toHaveBeenCalledWith(
        "en",
        expect.objectContaining({ search: "" }),
        "default",
        { offset: 0, limit: 6 },
        undefined,
      );
      expect(db.countUnknownValueCards).not.toHaveBeenCalled();
    },
  );

  it("re-reads the last page when a bookmarked page is past the end", async () => {
    const html = renderToStaticMarkup(
      await HomePage({
        params: Promise.resolve({ locale: "en" }),
        searchParams: Promise.resolve({ page: "9" }),
      }),
    );
    expect(db.findCatalogueCards).toHaveBeenNthCalledWith(
      1,
      "en",
      expect.anything(),
      "default",
      { offset: 48, limit: 6 },
      undefined,
    );
    expect(db.findCatalogueCards).toHaveBeenNthCalledWith(
      2,
      "en",
      expect.anything(),
      "default",
      expect.objectContaining({ offset: 6, limit: 6 }),
      undefined,
    );
    expect(html).toContain("Gold 7");
  });

  it("shows the existing no-match state when the database finds nothing", async () => {
    serve([]);
    const html = renderToStaticMarkup(
      await HomePage({
        params: Promise.resolve({ locale: "en" }),
        searchParams: Promise.resolve({ q: "missing" }),
      }),
    );
    expect(db.findCatalogueCards).toHaveBeenCalledTimes(1);
    expect(html).toContain("No cards match these filters.");
  });
});
