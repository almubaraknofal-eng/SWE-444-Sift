import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  countCatalogueCards,
  countUnknownValueCards,
  findCatalogueCards,
  type Prisma,
  type PublishedCardRow,
} from "@sift/db";
import HomePage from "./page";
import { getTranslator } from "@/lib/i18n";
import { CATALOGUE_PAGE_SIZE, pageHref } from "@/lib/pagination";

const decimal = (value: number) => ({ toString: () => String(value) }) as Prisma.Decimal;

/** Serve `rows` the way the database does: the total, and one LIMIT/OFFSET page of them. */
function serve(rows: PublishedCardRow[]) {
  vi.mocked(countCatalogueCards).mockResolvedValue(rows.length);
  vi.mocked(findCatalogueCards).mockImplementation(async (_locale, _filters, _sort, window) =>
    rows.slice(window.offset, window.offset + window.limit),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(countUnknownValueCards).mockResolvedValue(0);
});

vi.mock("@/lib/selection-state", () => ({
  loadSelectionState: async () => ({ compared: [], signedIn: false, savedIds: new Set() }),
}));
vi.mock("@/app/[locale]/compare/actions", () => ({ updateComparison: async () => {} }));
vi.mock("@/app/[locale]/shortlist/actions", () => ({ updateShortlist: async () => {} }));
vi.mock("@sift/db", () => ({
  countCatalogueCards: vi.fn(),
  countUnknownValueCards: vi.fn(),
  findCatalogueCards: vi.fn(),
}));
vi.mock("@/components/LocaleSwitch", () => ({ LocaleSwitch: () => null }));

describe("catalogue to detail navigation", () => {
  for (const locale of ["ar", "en"] as const) {
    it(`links each card name to its stable detail URL in ${locale}`, async () => {
      serve([
        {
          id: "card_test",
          rewardType: "cashback",
          bank: { nameAr: "بنك", nameEn: "Bank", entryUrls: [{ url: "https://bank.example/" }] },
          source: { url: "https://bank.example/cards/test" },
          verifiedAt: new Date("2026-10-21T09:00:00Z"),
          fee: null,
          translations: [{ name: locale === "ar" ? "بطاقة" : "Card" }],
          rewardTiers: [],
        },
      ]);
      const html = renderToStaticMarkup(
        await HomePage({ params: Promise.resolve({ locale }), searchParams: Promise.resolve({}) }),
      );
      expect(html).toContain(`href="/${locale}/cards/card_test"`);
      expect(html).toContain(locale === "ar" ? "بطاقة</a>" : "Card</a>");
      expect(html).toContain('href="https://bank.example/cards/test"');
      expect(html).toMatch(/datetime="2026-10-21T09:00:00.000Z"/i);
      expect(html).toContain(locale === "ar" ? "21 أكتوبر 2026" : "October 21, 2026");
    });

    for (const page of [1, 2]) {
      it(`preserves paginated detail links, active filters and isolated rates on page ${page} in ${locale}`, async () => {
        const t = getTranslator(locale);
        const rows: PublishedCardRow[] = Array.from({ length: 8 }, (_, index) => ({
          id: `card_${index + 1}`,
          rewardType: "cashback",
          bank: { nameAr: "بنك", nameEn: "Bank", entryUrls: [{ url: "https://bank.example/" }] },
          source: { url: "https://bank.example/cards/test" },
          verifiedAt: new Date("2026-10-21T09:00:00Z"),
          translations: [{ name: (locale === "ar" ? "بطاقة " : "Card ") + (index + 1) }],
          fee: { annualFee: decimal((index + 1) * 10) },
          rewardTiers: [
            {
              rewardType: "cashback",
              spendingCategory: "general",
              rate: decimal(0.7),
              rateUnit: "percent",
              minSpend: null,
            },
            {
              rewardType: "cashback",
              spendingCategory: "fuel",
              rate: decimal(11),
              rateUnit: "percent",
              minSpend: null,
            },
          ],
        }));
        serve(rows);
        vi.mocked(countUnknownValueCards).mockResolvedValue(1);
        const query = {
          page: String(page),
          sort: "fee",
          reward: "cashback",
          feeMax: "1000",
          income: "5000",
          sharia: "1",
        };
        const html = renderToStaticMarkup(
          await HomePage({
            params: Promise.resolve({ locale }),
            searchParams: Promise.resolve(query),
          }),
        );
        const filters = {
          search: "",
          rewardTypes: ["cashback"],
          feeMin: null,
          feeMax: 1000,
          income: 5000,
          sharia: true,
        };
        // The database gets the filters, the sort and one page's LIMIT/OFFSET; no slicing here.
        expect(findCatalogueCards).toHaveBeenCalledTimes(1);
        expect(findCatalogueCards).toHaveBeenCalledWith(
          locale,
          filters,
          "fee",
          { offset: (page - 1) * CATALOGUE_PAGE_SIZE, limit: CATALOGUE_PAGE_SIZE },
          undefined,
        );
        expect(countCatalogueCards).toHaveBeenCalledWith(locale, filters, undefined);
        for (const filter of ["fee", "income", "sharia"]) {
          expect(countUnknownValueCards).toHaveBeenCalledWith(filters, filter, undefined);
        }
        for (let index = 0; index < rows.length; index++) {
          const expected = page === 1 ? index < CATALOGUE_PAGE_SIZE : index >= CATALOGUE_PAGE_SIZE;
          expect(html.includes(`href="/${locale}/cards/${rows[index]?.id}"`)).toBe(expected);
        }
        expect(html.match(/<li /g)).toHaveLength(page === 1 ? 6 : 2);
        expect(html).toContain(t("catalogue.filters.matchCount", { count: 8 }));
        expect(html.match(/datetime="2026-10-21T09:00:00.000Z"/gi)).toHaveLength(
          page === 1 ? 6 : 2,
        );
        expect(html.split('href="https://bank.example/cards/test"').length - 1).toBe(
          page === 1 ? 6 : 2,
        );
        const otherPage = page === 1 ? 2 : 1;
        expect(html).toContain(
          `href="${pageHref(locale, query, otherPage).replaceAll("&", "&amp;")}"`,
        );
        expect(html).toContain("rtl:-scale-x-100");
        expect(html).toContain('<bdi class="whitespace-nowrap">11%</bdi>');
        expect(html).toContain('<bdi class="whitespace-nowrap">0.7%</bdi>');
        expect(html).toContain(t("catalogue.rewardType.cashback"));
        for (const key of ["unknownFee", "unknownIncome", "unknownSharia"] as const) {
          expect(html).toContain(t(`catalogue.filters.${key}`, { count: 1 }));
        }
        const form = html.split("<form")[1]?.split("</form>")[0] ?? "";
        expect(form).not.toContain('name="page"');
        expect(html).not.toMatch(/[\u0660-\u0669]/);
      });
    }
  }
});
