# SFT-63 (K-12): Zod schema validation

Zod 4 (`zod@4.6.7`) is Sift's single source of truth for data shapes that cross a boundary. Two examples exist: the admin card form (`packages/schema/src/card-form.ts`) and the extraction draft (`packages/schema/src/extraction.ts`).

## The five things to know

1. **A schema is a value that also gives you a type.** `const s = z.object({...})`, then `z.output<typeof s>` is the TypeScript type of valid data. One definition, no drift between runtime checks and types.
2. **`safeParse` never throws.** `s.safeParse(x)` returns `{ success: true, data }` or `{ success: false, error }`, and `error.issues` lists each `{ path, message }`. `validateExtraction` turns these into `"rewardTiers.0.rate: …"` lines that an administrator can read.
3. **Input and output types can differ.** `.transform()` changes the value after validation. The card form takes strings (what a `<form>` sends) and outputs numbers or `null` (`amount` in card-form.ts). The extraction schema has **no** transforms on figures on purpose: the model must already send a number, so nothing gets coerced.
4. **Be strict at trust boundaries.** `.strict()` rejects unknown keys, so a model that invents `annualFeeGuess` fails. `.nullable()` makes "not published" an explicit, required `null`, while `.optional()` would let the key be missing.
5. **Cross-field rules go in `.superRefine()`.** For example, "a cap period needs a cap" (both schemas) and "a prose field filled in one language must be filled in the other" (card form).

## Zod → JSON Schema

`z.toJSONSchema(schema)` exports the same schema as JSON Schema. `extractionJsonSchema()` uses it to build the model's `response_format`, so the prompt and the validator cannot disagree. Some Zod features cannot be expressed in JSON Schema (`.transform`, `.superRefine`). They still run in `safeParse`; they just aren't sent to the model. That's why the cap-period rule is enforced on our side only.

## Try it

```sh
pnpm --filter @sift/schema test          # extraction + harness tests, no network
```

Add a fixture to `packages/schema/test/fixtures/extractions/`, then a case to `extraction.test.ts`.
