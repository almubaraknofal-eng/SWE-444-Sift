/**
 * Stored extraction results (SFT-76). A fixture is the JSON an extractor returned for one card
 * page, saved once and replayed by the normalisation and diff tests (SFT-71) and the validation
 * tests (SFT-57), so they never call an AI provider. Fixtures live in ./fixtures/extractions as
 * `<name>.json`; see the README there for how to add one.
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const EXTRACTION_FIXTURES_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "extractions",
);

/** Every stored fixture name, without `.json`, sorted. */
export function listExtractionFixtures(): string[] {
  return readdirSync(EXTRACTION_FIXTURES_DIR)
    .filter((file) => file.endsWith(".json"))
    .map((file) => file.slice(0, -".json".length))
    .sort();
}

/** The raw JSON of one stored extraction, exactly as the extractor returned it. */
export function loadExtractionFixture(name: string): unknown {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new Error(`Bad fixture name: ${name}`);
  return JSON.parse(readFileSync(join(EXTRACTION_FIXTURES_DIR, `${name}.json`), "utf8"));
}
