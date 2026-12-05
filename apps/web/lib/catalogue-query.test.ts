import { beforeEach, describe, expect, it, vi } from "vitest";

const { findMany, count, queryRaw } = vi.hoisted(() => ({
  findMany: vi.fn(),
  count: vi.fn(),
  queryRaw: vi.fn(),
}));
vi.mock("../../../packages/db/src/client.js", () => ({
  prisma: { card: { findMany, count }, $queryRaw: queryRaw },
}));
import {
  catalogueConditions,
  containsPattern,
  countCatalogueCards,
  countPublishedCards,
  countUnknownValueCards,
  findCatalogueCards,
  findPublishedCardsForList,
  type CatalogueFilterInput,
} from "../../../packages/db/src/catalogue";

/** Prisma.sql template calls: (strings, ...values). Rebuild the SQL text with $n placeholders. */
function lastQuery(): { text: string; values: unknown[] } {
  const call = queryRaw.mock.calls.at(-1) as [TemplateStringsArray, ...unknown[]];
  // A finished Prisma.Sql (catalogueCardIdsQuery) carries its own $n text and values.
  const only = call[0] as unknown;
  if (call.length === 1 && only && typeof only === "object" && "text" in only && "values" in only) {
    const sql = only as { text: string; values: unknown[] };
    return { text: sql.text.replace(/\s+/g, " "), values: sql.values };
  }
  const [strings, ...params] = call;
  // Nested Prisma.Sql values flatten through their own `.sql` / `.values`.
  let text = strings[0] ?? "";
  const values: unknown[] = [];
  params.forEach((param, i) => {
    if (param && typeof param === "object" && "sql" in param && "values" in param) {
      const sql = param as { sql: string; values: unknown[] };
      let n = 0;
      text += sql.sql.replace(/\?/g, () => `$${values.length + ++n}`);
      values.push(...sql.values);
    } else {
      values.push(param);
      text += `$${values.length}`;
    }
    text += strings[i + 1] ?? "";
  });
  return { text: text.replace(/\s+/g, " "), values };
}

const none: CatalogueFilterInput = {
  search: "",
  rewardTypes: [],
  feeMin: null,
  feeMax: null,
  income: null,
  sharia: false,
};
const all: CatalogueFilterInput = {
  search: "gold",
  rewardTypes: ["cashback", "miles"],
  feeMin: 0,
  feeMax: 500,
  income: 10000,
  sharia: true,
};

describe("published catalogue queries", () => {
  beforeEach(() => vi.clearAllMocks());

  it.each(["en", "ar"] as const)(
    "enforces published status on %s list rows and counts",
    async (locale) => {
      const where = { id: { in: ["matched"] } };
      findMany.mockResolvedValue([]);
      count.mockResolvedValue(0);
      await findPublishedCardsForList(locale, where);
      await countPublishedCards(where);
      const publishedWhere = { AND: [{ status: "published" }, where] };
      expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: publishedWhere }));
      expect(count).toHaveBeenCalledWith({ where: publishedWhere });
      // The returned name stays in the UI language.
      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          select: expect.objectContaining({
            translations: { where: { locale }, select: { name: true } },
          }),
        }),
      );
    },
  );
});

describe("catalogue SQL (SFT-47)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("always starts with published status, whatever the filters", () => {
    for (const filters of [none, all]) {
      expect(catalogueConditions(filters)[0]?.sql).toBe("c.status = 'published'");
    }
    expect(catalogueConditions(none)).toHaveLength(1);
    expect(catalogueConditions(all)).toHaveLength(6);
  });

  it("matches LIKE wildcards and backslashes literally", () => {
    expect(containsPattern("gold")).toBe("%gold%");
    expect(containsPattern("100%")).toBe("%100\\%%");
    expect(containsPattern("a_b\\c")).toBe("%a\\_b\\\\c%");
  });

  it("binds every visitor value as a parameter, never as SQL text", () => {
    const sql = catalogueConditions({ ...all, search: "'; DROP TABLE card; --" });
    const text = sql.map((s) => s.sql).join(" ");
    expect(text).not.toContain("DROP");
    expect(sql.flatMap((s) => s.values)).toContain("%'; DROP TABLE card; --%");
  });

  it("leaves one filter out of an unknown-value count and adds its NULL test", async () => {
    queryRaw.mockResolvedValue([{ count: 2 }]);
    expect(await countUnknownValueCards(all, "fee")).toBe(2);
    const fee = lastQuery().text;
    expect(fee).not.toContain("fr.annual_fee");
    expect(fee).toContain("NOT EXISTS (SELECT 1 FROM fee fu");
    expect(fee).toContain("c.sharia_compliant = true");
    expect(fee).toContain("sift_search_normalize");

    await countUnknownValueCards(all, "sharia");
    const sharia = lastQuery().text;
    expect(sharia).toContain("c.sharia_compliant IS NULL");
    expect(sharia).not.toContain("c.sharia_compliant = true");
    expect(sharia).toContain("fr.annual_fee");
  });

  it.each(["en", "ar"] as const)(
    "counts only cards named in the %s locale, in the database",
    async (locale) => {
      queryRaw.mockResolvedValue([{ count: 7 }]);
      expect(await countCatalogueCards(locale, none)).toBe(7);
      const { text, values } = lastQuery();
      expect(text).toContain("SELECT count(*)::int AS count FROM card c JOIN card_translation n");
      expect(text).toContain("n.name <> ''");
      expect(values).toContain(locale);
    },
  );

  it.each([
    ["default", "ORDER BY b.name_en COLLATE public.sift_sort_en"],
    ["fee", "ORDER BY f.annual_fee ASC NULLS LAST, b.name_en COLLATE public.sift_sort_en"],
    ["rate", "ORDER BY coalesce(r.unit_rank, 3), r.max_rate DESC NULLS LAST, b.name_en"],
  ] as const)("sorts and pages in SQL: %s", async (sort, order) => {
    queryRaw.mockResolvedValue([{ id: "b" }, { id: "a" }]);
    findMany.mockResolvedValue([{ id: "a" }, { id: "b" }]);
    const rows = await findCatalogueCards("en", none, sort, { offset: 12, limit: 6 });
    const { text, values } = queryRaw.mock.calls.length ? lastQuery() : { text: "", values: [] };
    expect(text).toContain(order);
    expect(text).toContain("n.name COLLATE public.sift_sort_en, c.id");
    expect(text).toMatch(/LIMIT \$\d+ OFFSET \$\d+$/);
    expect(values.slice(-2)).toEqual([6, 12]);
    // Rows are read for exactly the page's ids, and kept in the SQL order.
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { AND: [{ status: "published" }, { id: { in: ["b", "a"] } }] },
      }),
    );
    expect(rows.map((row) => row.id)).toEqual(["b", "a"]);
  });

  it("uses the Arabic bank name and collation for the Arabic catalogue", async () => {
    queryRaw.mockResolvedValue([]);
    await findCatalogueCards("ar", none, "default", { offset: 0, limit: 6 });
    expect(lastQuery().text).toContain(
      "ORDER BY b.name_ar COLLATE public.sift_sort_ar, n.name COLLATE public.sift_sort_ar, c.id",
    );
    // No ids, no second query.
    expect(findMany).not.toHaveBeenCalled();
  });
});
