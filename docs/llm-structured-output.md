# SFT-62 (K-11): LLM structured output and JSON-schema prompting

What the team needs to know to work on extraction (S-44/S-45), using Sift's own code.

## 1. Ask for a schema, not for "JSON please"

Prompting "answer in JSON" gets you JSON most of the time. **Structured output** goes further: you send a JSON Schema in `response_format` and the server constrains decoding to it, so the answer has those keys and types. OpenAI-compatible servers take:

```json
"response_format": { "type": "json_schema",
  "json_schema": { "name": "sift_card_draft", "strict": true, "schema": { … } } }
```

Strict mode has rules your schema must follow: every object has `additionalProperties: false`, and every key is listed in `required`. An optional value is written as `"anyOf": [{…}, {"type": "null"}]` rather than leaving the key out. Our Zod schema produces exactly this (`.strict()` objects with `.nullable()` fields). `packages/schema/test/extraction.test.ts` checks it.

## 2. A valid shape is not a correct answer

Constrained decoding guarantees the _shape_, never the _truth_. That is why:

- **We validate again** with the same Zod schema (`validateExtraction`). Not every provider or model enforces strict mode, and a server may silently fall back to plain JSON mode.
- **`null` means "the page does not say".** The prompt says so explicitly, because models like to fill gaps with 0 or a plausible number. A 0 fee and an unknown fee mean different things to a visitor.
- **Numbers must be numbers.** `"rate": "1.5%"` fails validation and goes to manual review. It is never parsed into 1.5, and never coerced to 0 (S-45).
- **Language is checked.** The model reports `language`, and the worker compares it with the page's own language (`detectLanguage`). A translated draft fails.

## 3. Prompt rules that matter for bank pages

`apps/ingest/src/extract/extractor.ts` → `SYSTEM_PROMPT`:

- Copy only what the page states, word for word, in the page's language.
- Units are spelled out: SAR without symbols or separators, percentages as plain numbers.
- Give the model an escape hatch (`isCardPage: false`) so it doesn't invent a card from a listing page.
- `temperature: 0` makes re-checks repeatable, which keeps change detection (S-50) quiet.

## 4. Feed it text, not HTML

`pageText()` drops scripts, styles and markup and keeps table rows as `cell | cell`. That cuts tokens (and cost, see `docs/ai-provider.md`) by roughly 5–10×, and most fee figures live in tables.

## 5. Test without a model

Tests never call a model. Stored responses in `packages/schema/test/fixtures/extractions/` are replayed through a fake `ModelClient`, and `@sift/schema` tests cannot reach the network (`test/no-network.ts`). To capture a new case, save the model's raw JSON there and write the expectation by hand.
