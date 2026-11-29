import { describe, expect, it } from "vitest";
import {
  COMPARE_LIMIT,
  addToCompare,
  alignRewardTiers,
  currentPath,
  inSelectionOrder,
  parseCompareCookie,
  removeFromCompare,
  returnPath,
  rowDiffers,
  serializeCompare,
} from "./compare";

describe("parseCompareCookie", () => {
  it("reads ids in the order they were added", () => {
    expect(parseCompareCookie("card_b,card_a")).toEqual(["card_b", "card_a"]);
  });

  it("drops duplicates, bad ids and anything past the limit", () => {
    expect(parseCompareCookie("a,a, b ,<script>,c,d,e,f")).toEqual(["a", "b", "c", "d"]);
    expect(parseCompareCookie("a,b,c,d,e")).toHaveLength(COMPARE_LIMIT);
  });

  it("treats an empty or missing cookie as no selection", () => {
    expect(parseCompareCookie(undefined)).toEqual([]);
    expect(parseCompareCookie("")).toEqual([]);
    expect(parseCompareCookie(",,,")).toEqual([]);
  });

  it("round-trips through serializeCompare", () => {
    expect(parseCompareCookie(serializeCompare(["x", "y"]))).toEqual(["x", "y"]);
  });
});

describe("addToCompare", () => {
  it("adds a new card at the end", () => {
    expect(addToCompare(["a"], "b")).toEqual({ ids: ["a", "b"], outcome: "added" });
  });

  it("does nothing for a card that is already selected", () => {
    expect(addToCompare(["a", "b"], "a")).toEqual({ ids: ["a", "b"], outcome: "already" });
  });

  it("refuses a fifth card and keeps all four: nothing is silently dropped", () => {
    const four = ["a", "b", "c", "d"];
    const change = addToCompare(four, "e");
    expect(COMPARE_LIMIT).toBe(4);
    expect(change.outcome).toBe("full");
    expect(change.ids).toEqual(four);
  });
});

describe("removeFromCompare", () => {
  it("removes only that card", () => {
    expect(removeFromCompare(["a", "b", "c"], "b")).toEqual({
      ids: ["a", "c"],
      outcome: "removed",
    });
  });

  it("is a no-op for a card that is not selected", () => {
    expect(removeFromCompare(["a"], "z").ids).toEqual(["a"]);
  });
});

describe("inSelectionOrder", () => {
  it("orders rows like the selection and skips ids with no row (archived or unknown)", () => {
    const rows = [{ id: "c" }, { id: "a" }];
    expect(inSelectionOrder(["a", "gone", "c"], rows).map((r) => r.id)).toEqual(["a", "c"]);
  });
});

describe("returnPath", () => {
  it("keeps a path on this site, in the form's locale", () => {
    expect(returnPath("/en?sort=fee&page=2", "en")).toBe("/en?sort=fee&page=2");
    expect(returnPath("/ar/cards/card_a", "ar")).toBe("/ar/cards/card_a");
    expect(returnPath("/ar", "ar")).toBe("/ar");
    expect(returnPath("/en/compare", "ar")).toBe("/ar/compare");
    expect(returnPath("/ar/account", "ar")).toBe("/ar/account");
  });

  it("falls back to the catalogue for anything not same-origin", () => {
    for (const bad of [
      "https://evil.example/",
      "//evil.example",
      "/\\evil.example",
      "/ar\\..\\x",
      "/ar/%2f%2fevil.example",
      "/ar/\u0000",
      "/arabic",
      "javascript:alert(1)",
      42,
      undefined,
    ]) {
      expect(returnPath(bad, "ar"), String(bad)).toBe("/ar");
    }
  });
});

describe("currentPath", () => {
  it("rebuilds the query string, keeping repeated parameters", () => {
    expect(currentPath("/en", { reward: ["cashback", "miles"], sort: "fee" })).toBe(
      "/en?reward=cashback&reward=miles&sort=fee",
    );
    expect(currentPath("/ar/cards/x")).toBe("/ar/cards/x");
  });
});

describe("alignRewardTiers", () => {
  const tier = (spendingCategory: string, rate: number) => ({ spendingCategory, rate });

  it("puts the same category on one row and levels within it on their own rows", () => {
    const rows = alignRewardTiers([
      [tier("general", 0.5), tier("general", 1), tier("general", 2)],
      [tier("fuel", 11), tier("dining", 5), tier("general", 0.7)],
    ]);
    expect(rows.map((row) => `${row.category}#${row.level}/${row.levels}`)).toEqual([
      "general#1/3",
      "general#2/3",
      "general#3/3",
      "fuel#1/1",
      "dining#1/1",
    ]);
    expect(rows[0]?.tiers.map((t) => t?.rate)).toEqual([0.5, 0.7]);
    expect(rows[1]?.tiers.map((t) => t?.rate)).toEqual([1, undefined]);
    expect(rows[3]?.tiers.map((t) => t?.rate)).toEqual([undefined, 11]);
  });

  it("keeps a category's levels together even when it first appears late", () => {
    const rows = alignRewardTiers([
      [tier("general", 1)],
      [tier("fuel", 3), tier("general", 1), tier("general", 2)],
    ]);
    expect(rows.map((row) => `${row.category}#${row.level}`)).toEqual([
      "general#1",
      "general#2",
      "fuel#1",
    ]);
  });

  it("gives no rows for cards without tiers", () => {
    expect(alignRewardTiers([[], []])).toEqual([]);
  });
});

describe("rowDiffers", () => {
  it("marks a row when any value differs", () => {
    expect(rowDiffers(["0", "350"])).toBe(true);
    expect(rowDiffers(["0", "0", "0"])).toBe(false);
  });

  it("never marks a single card", () => {
    expect(rowDiffers(["0"])).toBe(false);
  });
});
