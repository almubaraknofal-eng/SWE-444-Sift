import { describe, expect, it } from "vitest";
import {
  COMPARE_LIMIT,
  addToCompare,
  currentPath,
  inSelectionOrder,
  parseCompareCookie,
  removeFromCompare,
  rowDiffers,
  safeLocalPath,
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

describe("safeLocalPath", () => {
  it("keeps a path on this site in the same locale", () => {
    expect(safeLocalPath("/en?sort=fee&page=2", "en")).toBe("/en?sort=fee&page=2");
    expect(safeLocalPath("/ar/cards/card_a", "ar")).toBe("/ar/cards/card_a");
    expect(safeLocalPath("/ar", "ar")).toBe("/ar");
  });

  it("falls back to the catalogue for anything else", () => {
    for (const bad of [
      "https://evil.example/",
      "//evil.example",
      "/en/x",
      "/arabic",
      "/ar\\..\\x",
      "/ar/\u0000",
      42,
      undefined,
    ]) {
      expect(safeLocalPath(bad, "ar")).toBe("/ar");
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

describe("rowDiffers", () => {
  it("marks a row when any value differs", () => {
    expect(rowDiffers(["0", "350"])).toBe(true);
    expect(rowDiffers(["0", "0", "0"])).toBe(false);
  });

  it("never marks a single card", () => {
    expect(rowDiffers(["0"])).toBe(false);
  });
});
