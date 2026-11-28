import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Prisma, type PublishedCardDetailRow } from "@sift/db";
import { buildComparisonRows, ComparisonTable } from "./ComparisonTable";
import { getTranslator } from "@/lib/i18n";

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

function tier(rate: number, minSpend: number | null) {
  return {
    id: `tier_${rate}`,
    rewardType: "cashback" as const,
    spendingCategory: "general" as const,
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

  it("adds one row per tier number so tiers compare row by row", () => {
    const rows = buildComparisonRows(
      [
        card("a", { rewardTiers: [tier(0.5, 500), tier(1, 5000)] }),
        card("b", { rewardTiers: [tier(1, null)] }),
      ],
      t,
      "en",
    );
    const tierRows = rows.filter((row) => row.id.startsWith("tier-"));
    expect(tierRows.map((row) => row.label)).toEqual(["Reward tier 1", "Reward tier 2"]);
    // Card b has no second tier: said in words.
    expect(tierRows[1]?.cells[1]?.content).toBe("No tier 2");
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
