import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Prisma, type PublishedCardDetailRow } from "@sift/db";
import { buildComparisonRows, ComparisonTable } from "./ComparisonTable";
import { getTranslator } from "@/lib/i18n";
import { rowDiffers } from "@/lib/compare";

vi.mock("@/app/[locale]/compare/actions", () => ({ updateComparison: async () => {} }));

function card(id: string, overrides: Partial<PublishedCardDetailRow> = {}): PublishedCardDetailRow {
  return {
    id,
    rewardType: "cashback",
    shariaCompliant: null,
    bank: { nameAr: "بنك", nameEn: "Bank", entryUrls: [{ url: "https://bank.example/" }] },
    source: { url: "https://bank.example/cards/" + id },
    verifiedAt: new Date("2026-10-21T09:00:00Z"),
    minMonthlyIncome: null,
    rewardTiers: [],
    fee: {
      annualFee: new Prisma.Decimal(0),
      issuanceFee: null,
      supplementaryCardFee: null,
      fxMarkupPct: null,
      cashAdvanceFee: null,
      latePaymentFee: null,
    },
    translations: [
      {
        name: `Card ${id}`,
        feeWaiverCondition: null,
        benefitsDescription: null,
        rewardConditions: null,
        eligibility: null,
      },
    ],
    ...overrides,
  };
}

type Tier = PublishedCardDetailRow["rewardTiers"][number];

function tier(
  rate: number,
  minSpend: number | null,
  spendingCategory: Tier["spendingCategory"] = "general",
): Tier {
  return {
    id: `tier_${spendingCategory}_${rate}`,
    rewardType: "cashback" as const,
    spendingCategory,
    rate: new Prisma.Decimal(rate),
    rateUnit: "percent" as const,
    cap: null,
    capPeriod: null,
    minSpend: minSpend === null ? null : new Prisma.Decimal(minSpend),
    translations: [],
  };
}

const t = getTranslator("en");

describe("buildComparisonRows", () => {
  it("gives every row one cell per card, in the selection order", () => {
    const rows = buildComparisonRows([card("a"), card("b"), card("c")], t, "en");
    for (const row of rows) expect(row.cells).toHaveLength(3);
  });

  it("writes an unpublished value as “not published”, never blank", () => {
    const rows = buildComparisonRows([card("a"), card("b")], t, "en");
    const issuance = rows.find((row) => row.id === "issuanceFee");
    for (const cell of issuance?.cells ?? [])
      expect(cell.content).toBe("Not published by the bank");
  });

  it("compares tiered rewards row by row, not as one headline number", () => {
    const rows = buildComparisonRows(
      [
        card("a", { rewardTiers: [tier(0.5, 500), tier(1, 5000)] }),
        card("b", { rewardTiers: [tier(1, null)] }),
      ],
      t,
      "en",
    );
    const tierRows = rows.filter((row) => row.id.startsWith("tier-"));
    expect(tierRows.map((row) => row.label)).toEqual([
      "Reward: General spending, level 1",
      "Reward: General spending, level 2",
    ]);
    // Card b has no second level: said in words, and the row is a difference.
    expect(tierRows[1]?.cells[1]?.content).toBe("Not published by the bank");
    expect(rowDiffers(tierRows[1]?.cells.map((cell) => cell.key) ?? [])).toBe(true);
    // Each tier keeps its own figures (0.5% from SAR 500 vs 1% from SAR 5,000).
    const level1 = renderToStaticMarkup(<>{tierRows[0]?.cells[0]?.content}</>);
    const level2 = renderToStaticMarkup(<>{tierRows[1]?.cells[0]?.content}</>);
    expect(level1).toContain("0.5%");
    expect(level1).toContain("500");
    expect(level2).toContain("1%");
    expect(level2).toContain("5,000");
  });

  it("lines tiers up by spending category, so dining is compared with dining", () => {
    const rows = buildComparisonRows(
      [
        card("a", { rewardTiers: [tier(1, null, "general"), tier(5, null, "dining")] }),
        card("b", { rewardTiers: [tier(4, null, "dining"), tier(11, null, "fuel")] }),
      ],
      getTranslator("ar"),
      "ar",
    );
    const tierRows = rows.filter((row) => row.id.startsWith("tier-"));
    expect(tierRows.map((row) => row.id)).toEqual([
      "tier-general-1",
      "tier-dining-1",
      "tier-fuel-1",
    ]);
    expect(tierRows[1]?.label).toBe("المكافأة: المطاعم");
    const dining = tierRows[1]?.cells.map((cell) => renderToStaticMarkup(<>{cell.content}</>));
    expect(dining?.[0]).toContain("5%");
    expect(dining?.[1]).toContain("4%");
    expect(tierRows[0]?.cells[1]?.content).toBe("لم ينشرها البنك");
    expect(tierRows[2]?.cells[0]?.content).toBe("لم ينشرها البنك");
  });
});

describe("<ComparisonTable>", () => {
  it("associates headers: column headers per card, a row header per attribute", () => {
    const html = renderToStaticMarkup(
      <ComparisonTable locale="en" t={t} cards={[card("a"), card("b")]} />,
    );
    expect(html.match(/<th scope="col"/g)).toHaveLength(3);
    expect(html).toContain('<th scope="row"');
    expect(html).toContain('<caption id="compare-caption"');
  });

  it("labels rows that differ in words as well as shading", () => {
    const html = renderToStaticMarkup(
      <ComparisonTable
        locale="en"
        t={t}
        cards={[
          card("a"),
          card("b", {
            fee: {
              ...(card("b").fee as NonNullable<PublishedCardDetailRow["fee"]>),
              annualFee: new Prisma.Decimal(350),
            },
          }),
        ]}
      />,
    );
    // Annual fee differs (0 vs 350); the bank name (Bank vs Bank) does not.
    expect(html.match(/>Differs</g)?.length).toBeGreaterThanOrEqual(1);
    const bankRow = html.slice(html.indexOf("Issuing bank"), html.indexOf("Reward type"));
    expect(bankRow).not.toContain("Differs");
  });

  it("never leaves a cell blank: four cards with nothing published all say so", () => {
    const empty = (id: string) =>
      card(id, { fee: null, verifiedAt: null, source: { url: "not a url" } });
    const cards = [empty("a"), empty("b"), empty("c"), empty("d")];
    for (const row of buildComparisonRows(cards, t, "en")) {
      expect(row.cells).toHaveLength(4);
      if (row.id === "bank" || row.id === "rewardType") continue;
      for (const cell of row.cells) {
        const text = renderToStaticMarkup(<>{cell.content}</>);
        expect(text.trim(), row.id).not.toBe("");
      }
    }
    const fee = buildComparisonRows(cards, getTranslator("ar"), "ar").find(
      (row) => row.id === "annualFee",
    );
    expect(fee?.cells.map((cell) => cell.content)).toEqual(Array(4).fill("لم ينشرها البنك"));
  });

  it("follows the page direction: card columns in selection order, no forced ltr", () => {
    const html = renderToStaticMarkup(
      <ComparisonTable
        locale="ar"
        t={getTranslator("ar")}
        cards={[card("a"), card("b"), card("c"), card("d")]}
      />,
    );
    // The table inherits <html dir="rtl">, so the first column in the DOM is drawn on the right.
    expect(html).not.toMatch(/dir="ltr"[^>]*>\s*<table|<table[^>]*dir=/);
    const order = ["Card a", "Card b", "Card c", "Card d"].map((name) => html.indexOf(name));
    expect(order).toEqual([...order].sort((x, y) => x - y));
  });

  it("keeps the attribute column pinned to the start side for scrolling on a phone", () => {
    const html = renderToStaticMarkup(
      <ComparisonTable locale="ar" t={getTranslator("ar")} cards={[card("a")]} />,
    );
    expect(html).toContain("sticky start-0");
    expect(html).toContain('role="region"');
    expect(html).toContain('tabindex="0"');
  });

  it("gives each remove button the card name in the visitor's language", () => {
    const html = renderToStaticMarkup(
      <ComparisonTable locale="ar" t={getTranslator("ar")} cards={[card("a")]} />,
    );
    expect(html).toContain('aria-label="أزل Card a من المقارنة"');
  });
});
