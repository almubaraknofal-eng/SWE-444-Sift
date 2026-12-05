# Stored extraction results

Each `<name>.json` here is what an extractor returned for one card page (the `ExtractedCard`
shape in `packages/schema/src/extraction.ts`, or a deliberately broken response for the
validation tests). Tests load them with `loadExtractionFixture(name)` from
`../../extraction-fixtures.ts`. Unit tests in this package cannot reach the network, so a test
that needs an extraction must use one of these.

Naming: `<case>-<before|after>.json` for a diff pair (`tiers-reordered-before.json`,
`tiers-reordered-after.json`), `<case>.json` otherwise. Every value is fictional or copied from a
public bank page; never commit an API key, a prompt log or personal data.
