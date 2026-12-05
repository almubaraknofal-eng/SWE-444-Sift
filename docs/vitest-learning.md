# Writing a Vitest unit test in Sift

## Add and run a case

From the repository root after `pnpm install`, run the discovery example with one command. It runs offline and needs no database.

```sh
pnpm --filter @sift/db exec vitest run unit/
```

Add a case to the existing suite when changing a rule it covers. For a new database unit, put a `*.test.ts` file in `packages/db/unit/` and run the same command. The root `pnpm test` also runs these tests alongside the existing PostgreSQL integration tests.

## Choose an observable result

**Discovery confidence.** A sitemap supplies no confidence score. A classifier can explicitly report zero. Sift stores the first as `null` and the second as `0`. Replacing `?? null` with `|| null` would quietly erase the distinction.

The discovery test imports two small, typed records from a fixture. It calls the real `saveDiscoveryCandidates`, substitutes a Prisma transaction with `vi.mock`, and uses a `vi.fn()` to record the batch sent to the database. Its assertion pairs each URL with its expected confidence, so swapping the values also fails. Transaction rollback and database constraints are covered by the PostgreSQL suite. [Fixture](../packages/db/unit/fixtures/discovery-candidates.ts) · [Unit test](../packages/db/unit/discovery-normalisation.test.ts) · [Integration tests](../packages/db/test/discovery.test.ts)

**Reward rates.** The card form receives text. Its `it.each` table pairs `"1.5"` and `" 1.50 "` with the expected number `1.5`. A third input, `"1.05"`, must keep the hundredths digit. Each row builds a fresh form and checks the tier the caller receives.

```ts
expect(parseCardForm(card)).toMatchObject({
  ok: true,
  values: { tiers: [{ rate: expected, rateUnit: "percent" }] },
});
```

To cover another spelling, add its input and expected number to the table. [Rate cases](../apps/web/lib/admin/card-form.test.ts)

For a change of your own, name the test after the outcome a caller relies on. Pick the smallest input that could expose a wrong result. Mock an external dependency such as a database write when its input is the observable result. Pure transformations like the rate parser can run directly.

## Test extraction diffs when SFT-71 lands

The extraction normaliser and diff are still pending. The card form preserves the administrator's tier order. SFT-71 has a different contract for comparing two extractions of the same card. Feed a stored before/after pair through the production normaliser and diff when that path exists. Keep the card, categories, units and unrelated fields fixed across each pair.

| Before and after                                           | Expected diff                                              |
| ---------------------------------------------------------- | ---------------------------------------------------------- |
| The same dining and fuel tiers arrive in reverse order.    | Empty.                                                     |
| The same percent rate is written as `1.5` and `1.50`.      | Empty after numeric normalisation.                         |
| Dining cashback changes from 1% to 1.5%. Fuel stays at 2%. | Exactly one change naming the dining rate, old 1, new 1.5. |

JSON numbers `1.5` and `1.50` are already identical after parsing. Preserve the original spellings if the extraction contract accepts text. Once the rounding precision is defined, test distinct numbers that round to the same rate. Write expected changes as literals so a bug in the comparator cannot generate its own passing expectation. [SFT-71 acceptance criteria](https://linear.app/swe444sift/issue/SFT-71/s-50-normalise-canonically-before-diffing)

## The harness (SFT-76)

- `pnpm test` at the root first runs `scripts/check-test-wiring.mjs`, which fails if any package under `apps/` or `packages/` has a `*.test.*` file but no `test` script. Then it runs every package's own `test` script. CI runs exactly this, so a test file added anywhere runs in CI or the build goes red.
- Runners per package: `apps/web`, `packages/schema` and `packages/db/unit` use Vitest. `packages/db/test` (PostgreSQL) and `apps/ingest` keep `node --test`. Both run under `pnpm test`.
- Extraction, normalisation and diff tests live in `packages/schema` and use stored fixtures. Load one with `loadExtractionFixture(name)` from `packages/schema/test/extraction-fixtures.ts`. The files are in `packages/schema/test/fixtures/extractions/`, and the README there explains naming. In this package the setup file `test/no-network.ts` makes any `fetch` fail the test, so a live model or bank call cannot slip in.
