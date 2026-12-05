import { describe, expect, it } from "vitest";
import { listExtractionFixtures, loadExtractionFixture } from "./extraction-fixtures";

describe("test harness (SFT-76)", () => {
  it("refuses network access, so tests must use stored fixtures", async () => {
    await expect(fetch("https://api.example.test/v1/extract")).rejects.toThrow(
      /stored fixture from packages\/schema\/test\/fixtures\/extractions/,
    );
  });

  it("loads every stored extraction fixture as JSON", () => {
    for (const name of listExtractionFixtures()) {
      expect(loadExtractionFixture(name), name).toBeTypeOf("object");
    }
  });

  it("only loads fixtures by plain name", () => {
    expect(() => loadExtractionFixture("../../package")).toThrow(/Bad fixture name/);
  });
});
