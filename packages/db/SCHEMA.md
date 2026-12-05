# Schema notes

The database schema lives in [`prisma/schema.prisma`](prisma/schema.prisma); migrations are in [`prisma/migrations`](prisma/migrations). This file explains the rules behind it. Update it in the same pull request whenever the data shape changes (Definition of Done, item 8).

Prisma models are PascalCase (`CardTranslation`); Postgres tables and columns are snake_case (`card_translation.fee_waiver_condition`). Every table maps with `@@map` / `@map`, so raw SQL and the Prisma client both read naturally.

## Four rules

1. **NULL is not zero.** A figure the bank has not published is `NULL`. `0` means the bank published "free" / "zero". Figure columns (fees, income, caps, Sharia flag) are nullable and have **no default**, so nothing can silently become `0` or `false`. The UI must show `NULL` as "not published", never as "free".
2. **Never inferred.** `card.sharia_compliant` is set only when the bank states it. `NULL` = unknown, `false` = the bank says it isn't.
3. **Prose once per language.** Card and reward prose lives in a `*_translation` table with a `locale` (`ar` | `en`) and a unique `(parent_id, locale)` pair. The `card` and `reward_tier` tables hold only language-neutral facts. One exception: a bank's name is a short, fixed pair stored as two columns, `bank.name_ar` and `bank.name_en`, not in a translation table.
4. **Filterable values are enums.** Anything a visitor can filter or sort by is a Postgres enum or a typed numeric column, never free text. Enum labels are translated once in the UI.

## Bank registration (SFT-48)

Migration `20261128175807_bank_registration` adds `bank.crawl_cadence_days` (default 7, CHECK 1–90) and the nullable `bank_entry_url.locale`. Both are additive, so existing rows keep working. Registration refuses a site whose domain (ignoring a leading `www.`) another bank already uses. That check is a warning in the admin form, not a database rule, because SFT-21 deliberately grants no implicit `www` trust. Lanes A and E: the scheduler (SFT-70) can read the cadence from `crawl_cadence_days`.

## Card-page discovery trail (SFT-50)

Migration `20261205170000_crawl_run_records` (SFT-70) adds the run record columns `candidates_found`, `requests_created`, `error_count` and `errors` to `crawl_run`, with defaults, so existing rows stay valid. It CHECKs the counts are non-negative. It also adds the partial unique index `crawl_run_one_running_per_bank`: the database refuses a second `running` run for a bank, so two worker instances (an old and a new deployment, say) cannot crawl one bank at once. Any older duplicate `running` rows are closed as `failed` first.

Migration `20261129200726_discovery_candidates` adds `discovery_candidate` and the enums `discovery_stage` and `discovery_decision`. It is additive: a new table with a foreign key to `crawl_run`, and nothing existing changes. Each row is one URL that card-page discovery considered in a crawl run. It records the stage that found it (`sitemap`, `heuristic`, or `ai` when the classifier decided), the decision (`candidate`, `rejected`, `pending`) and why. This is the record an administrator reads to see where each candidate came from. Rows are unique per `(crawl_run_id, url)` and are deleted with their run. `confidence` is CHECKed to 0–1. Nothing here is published: a candidate only says "extract this page next".

Write a run's trail with `saveDiscoveryCandidates(crawlRunId, result.decisions)`. Saving again replaces it, atomically. Read it with `findDiscoveryCandidates(crawlRunId)` (`@sift/db`) or from a terminal:

```bash
pnpm --filter @sift/db db:discovery                 # latest 10 runs and how many URLs each considered
pnpm --filter @sift/db db:discovery <crawlRunId>    # every URL: stage, decision, reason, confidence
pnpm --filter @sift/db db:discovery <crawlRunId> --json
```

`pnpm --filter @sift/db test` exercises both functions and the CHECK against a migrated database. Without `DATABASE_URL` it skips, and CI runs it. Every write rolls back.

## Official source contract (SFT-21)

This shared contract affects catalogue, bank registration, publishing and ingestion.
Review the new migration, Prisma model/query changes and shared URL helper separately
from the UI, and coordinate them with the owners of those lanes before merging.

- Only exact HTTP(S) origins registered in `BankEntryUrl` authorize product sources.
  Display homepages grant no authority. Register alternate language sites, subdomains,
  schemes or non-default ports explicitly; there is no implicit www or suffix trust.
- `normalizeSourceUrl` uses the browser URL parser, including percent encoding Arabic
  paths. Normalize URLs before storing them for publication. Credentials, IP literals,
  malformed escapes, whitespace and backslashes are rejected. The supported host policy
  is ASCII DNS: IDN/A-label hosts fail closed pending a reviewed SQL IDNA implementation.
  SQL checks normalized persisted URLs; shared vectors exercise browser/SQL parity.
- Deferred constraint triggers validate final transaction state for **published cards**:
  the same-bank product source must have an approved HTTP(S) origin and the card must
  have a non-null, finite `verifiedAt`. Draft and archived source URLs remain editable.
  Registry/source domain moves can happen atomically in either order. No date is invented:
  publishing must supply a genuine human verification time. A database cannot prove that
  the verification occurred. Fetch times, publication times and the clock are not substitutes.
- A private `bank_source_guard` revision row serializes card, source and registry writes.
  Narrow security-definer trigger functions use fixed `pg_catalog, public` search paths;
  direct PUBLIC access to the guard and trigger functions is revoked. Source writers need
  no bank UPDATE permission and gain no authority-editing rights. Deployment owners must
  review their actual role grants; no application privileges are granted by this migration.
  Concurrent multi-bank transactions may need ordinary deadlock/serialization retries.
- The composite card/source foreign key prevents cross-bank references. It is deferred
  for coordinated edits; source deletion stays restricted. Product sources and per-figure
  PDF citations remain separate. URL checks do not verify reachability, redirects or page
  contents: the registered domains and actual product page still require human review.
- The UI uses the stored verification timestamp and existing locale-aware `formatDate`.
  Legacy missing/invalid dates display an explicit unavailable label without fabrication.

The new `20261107000000_official_card_sources` migration adds the private guard model
and constraints without changing earlier migrations, rewriting records or backfilling dates.
It locks participating tables with bounded lock/statement timeouts, and preflights existing
published cards. Invalid published data aborts the transaction; an owner must genuinely
verify/correct it before retrying. Draft URLs are not a deployment blocker. Review legacy
published records, registered origins and the cross-bank foreign key before deployment.
If deployment fails, the database owner must confirm rollback and resolve Prisma's failed
migration record before retrying. Reverting application code does not remove constraints;
prefer a reviewed forward migration over weakening publication integrity.

Run `SIFT_TEST_DATABASE=1 pnpm --filter @sift/db db:source:check` only against an isolated
local test database after applying migrations (PowerShell: set `$env:SIFT_TEST_DATABASE='1'`).
The checker explicitly flushes deferred constraints before rolling back every scenario.
It covers URL policy, verification dates, draft/archive edits, publication, domain transitions,
source deletion and restricted writer privileges. Its transactional test roles require
CREATEROLE (available on CI's disposable PostgreSQL 16 service). No test roles or fixture
writes survive rollback. Local live database, deployment upgrade and concurrent-session
verification remain required where PostgreSQL infrastructure is available.

## Card identity

SFT-66 uses the existing unique **`(bank_id, canonical_url)`** key. The crawler, discovery persistence, and admin card creation share URL canonicalisation. They remove fragments and known tracking parameters while preserving product paths and meaningful query parameters. Discovery also canonicalises previously stored URLs for comparison.

The discovery audit records a `potential_change` and a matched card ID when a URL belongs to one published card in that bank. A URL with conflicting owners or a URL reserved by an unpublished card is `unresolved`. A new URL and exact normalised English product name can produce one or more `card_url_match` proposals. Name normalisation folds Unicode compatibility characters, case and whitespace. It preserves punctuation and product variants such as “Plus”.

The extraction recorder resolves the identity again against the current catalogue. For a published match, SFT-71 compares the published values in the draft's language with the validated extraction. A real difference queues a `pending_request` of kind `field_change` with the existing `card_id`. Failed validation retains that link for review, and equivalent drafts produce no request. The new-card approval path accepts only `new_card` requests. SFT-72 owns the field-level review and application of pending changes.

An administrator confirms a stored proposal in **Card URL matches**. The transaction checks the registered bank origin, the current card version, and ownership of the new URL. It records the reviewer and updates the existing card's canonical URL while keeping its ID, publication state and provenance links. Old discovery records have a null identity until their run is recorded again.

### Withdrawal safety

SFT-73 assesses presence when the scheduled crawl finishes. The transaction locks the open run and commits its final status, presence updates and any withdrawal requests together. An inclusive 40% drop from the last completed successful run for that bank marks the run `aborted_guard`. Incomplete discovery also uses that status. The explanation appears in the existing **Crawl runs** detail page. Failed and suspect runs supply neither absence evidence nor future baselines.

A trusted positive run with a positive prior baseline can advance absences for published cards in its host and robots scope. The first trustworthy run establishes a baseline. Card identities with inconclusive URLs or active URL-move proposals wait for clearer evidence. An exact canonical sighting on a trusted run clears the counter and sets `last_seen_at`.

On the third valid absence the worker queues one pending `withdrawal` linked to the card, its existing source and the finishing crawl. Its versioned evidence payload contains the absence count and nullable ISO last sighting. The queue opens a read-only detail view with that evidence and the originating crawl from `crawl_run_id`. It also reads older unversioned evidence from the development seed. A replay cannot increment twice, and an open withdrawal prevents a new duplicate. Decisions on pending withdrawals belong to SFT-74, which should re-check the current presence evidence before applying one. SFT-79 can use trusted sightings for verification-date refresh. The guard writes observation metadata only.

## Tables

| Table                     | What it holds                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bank`                    | A bank: `slug`, `name_ar`, `name_en`, `homepage_url`, `active`, and `crawl_cadence_days` (how often the scheduler re-checks it; default 7, CHECK 1–90; S-28, S-48).                                                                                                                                                                                                                                           |
| `bank_entry_url`          | The bank's registered official URLs (S-28). The crawler starts only from these. Unique `(bank_id, url)`. `locale` (`ar` \| `en` \| NULL) says which language version of the site it is; NULL for URLs registered before SFT-48. Stored normalised: HTTPS, lowercase host, no query, fragment or trailing slash after a path.                                                                                  |
| `source`                  | One fetched official document: `url`, `source_type` (`html` \| `pdf`), `fetched_at`, optional `content_hash` (for the deferred S-49 pre-check).                                                                                                                                                                                                                                                               |
| `card`                    | Language-neutral card facts: bank, identity (`canonical_url`, `normalised_name`), `status`, `reward_type`, `network`, `sharia_compliant`, `min_monthly_income` (SAR / month), the official `source_id`, `verified_at`, and absence tracking (`consecutive_absences`, `last_seen_at`).                                                                                                                         |
| `fee`                     | One row per card (`card_id` is the primary key) with the six numeric fee fields — see below.                                                                                                                                                                                                                                                                                                                  |
| `card_translation`        | Per locale: `name`, `benefits_description`, `reward_conditions`, `eligibility`, `fee_waiver_condition`.                                                                                                                                                                                                                                                                                                       |
| `card_field_source`       | Which `source` each individual figure came from, so a PDF-only figure can be marked. `field_name` is a dotted path, e.g. `fee.annual_fee`, `card.sharia_compliant`, `reward_tier.0.rate`, `card_translation.ar.eligibility`. A figure without a row here falls back to `card.source_id`.                                                                                                                      |
| `reward_tier`             | One row per tier (never a JSON blob): `reward_type`, `spending_category`, `rate` + `rate_unit`, `cap` + `cap_period`, `min_spend`, `sort_order`. Unique `(card_id, sort_order)` keeps tier order deterministic. `rate` is `DECIMAL(10,4)`, so `1.5` and `1.50` are equal.                                                                                                                                     |
| `reward_tier_translation` | The prose `condition` that unlocks a tier, per locale.                                                                                                                                                                                                                                                                                                                                                        |
| `user`                    | Auth.js user plus Sift fields: `password_hash` (email + password, S-21), `role` (`user` \| `admin`, default `user`), `locale` preference, `digest_opt_in` (default `false`; confirming the email turns it on, S-53), `unsubscribe_token` (unique, for one-click unsubscribe, S-55), `email_bounced_at` (a hard bounce or spam complaint was reported; no mail is sent while set, T-15). Visitors have no row. |
| `account`                 | Auth.js OAuth accounts (adapter-shaped).                                                                                                                                                                                                                                                                                                                                                                      |
| `session`                 | Auth.js database sessions.                                                                                                                                                                                                                                                                                                                                                                                    |
| `verification_token`      | Auth.js email-verification tokens (S-53).                                                                                                                                                                                                                                                                                                                                                                     |
| `shortlist`               | A user's saved cards. Unique `(user_id, card_id)`.                                                                                                                                                                                                                                                                                                                                                            |
| `crawl_run`               | One crawl of one bank: `trigger`, `status`, timings, `pages_fetched`, `cards_found`, `candidates_found`, `requests_created`, `error_count`, `errors` (JSON `[{url, detail}]`, first 200), `error` (S-29, S-48). At most one `running` row per bank (partial unique index). `aborted_guard` = the run-level collapse guard stopped it (S-51).                                                                  |
| `discovery_candidate`     | One URL card-page discovery considered in a crawl run (SFT-50): `url`, `stage` (which stage found it), `decision`, `reason`, and for the ai stage `confidence` (0–1) and `classifier`; `found_on` (sitemap file or linking page), `link_text`. Unique `(crawl_run_id, url)`.                                                                                                                                  |
| `pending_request`         | Everything the pipeline proposes, held out of the catalogue until an admin decides (S-30, S-32, S-37, S-46): `kind`, `status`, `bank_id`, optional `card_id` / `crawl_run_id`, `source_id`, the extracted draft in `payload` (JSON, shape owned by `@sift/schema`), `validation_errors`, and the review (`reviewed_by`, `reviewed_at`, `review_note`).                                                        |
| `card_change`             | Field-level diff written on approval (S-50): `field_name` (same dotted path as `card_field_source`), `locale` for prose fields, `old_value`, `new_value` (JSON), `approved_at`. The daily digest (S-54) sends rows where `notified_at IS NULL`, then stamps them — notifications fire on approval, not on detection.                                                                                          |
| `digest_send`             | One daily digest email (S-54): `user_id`, `digest_date` (UTC day), `change_ids` reported, `provider_message_id`, `sent_at`. Unique `(user_id, digest_date)`: claimed before sending, so a retried run never sends twice. See docs/email.md.                                                                                                                                                                   |

`payload` and `card_change.old_value / new_value` are the only JSON columns. They hold drafts and audit history, never anything the catalogue filters on.

## The seven fee fields

| #   | Field              | Where                                   | Type / unit          |
| --- | ------------------ | --------------------------------------- | -------------------- |
| 1   | Annual fee         | `fee.annual_fee`                        | `DECIMAL(12,2)`, SAR |
| 2   | Issuance fee       | `fee.issuance_fee`                      | `DECIMAL(12,2)`, SAR |
| 3   | Supplementary card | `fee.supplementary_card_fee`            | `DECIMAL(12,2)`, SAR |
| 4   | FX markup          | `fee.fx_markup_pct`                     | `DECIMAL(6,3)`, %    |
| 5   | Cash advance       | `fee.cash_advance_fee`                  | `DECIMAL(12,2)`, SAR |
| 6   | Late payment       | `fee.late_payment_fee`                  | `DECIMAL(12,2)`, SAR |
| 7   | Annual-fee waiver  | `card_translation.fee_waiver_condition` | text, per locale     |

Each is its own nullable column with no default. The waiver condition is prose, so rule 3 puts it in `card_translation`. Fees live in their own `fee` table because the plan names it as one of the core tables. Filter on them from the card with a relation filter, backed by an index on `fee.annual_fee`:

```ts
prisma.card.findMany({ where: { status: "published", fee: { annualFee: { lte: 0 } } } });
```

**"Unknown fee" has two shapes.** A fee is unpublished if the card has no `fee` row at all, or if it has a `fee` row whose column is `NULL`. A query for unknown fees must match both, e.g. `OR: [{ fee: null }, { fee: { annualFee: null } }]`. To keep this simple, **always create the `fee` row together with the card** (in the seed and in the approval code), even when every amount is `NULL`; then "unknown" is always just `NULL`.

Money is `Decimal`, never `Float`. In TypeScript the client returns `Prisma.Decimal`; convert at the edge, not in storage.

## Enums

| Enum                     | Values                                                                                                                                                                                            |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `locale`                 | `ar`, `en`                                                                                                                                                                                        |
| `card_status`            | `draft`, `published`, `archived` — public queries must filter `status = published` in the query itself                                                                                            |
| `reward_type`            | `cashback`, `points`, `miles`, `none`                                                                                                                                                             |
| `card_network`           | `visa`, `mastercard`, `amex`, `mada`, `unionpay` (nullable on `card`)                                                                                                                             |
| `spending_category`      | `general` (all purchases), `dining`, `groceries`, `fuel`, `travel`, `airlines`, `hotels`, `online`, `international`, `entertainment`, `shopping`, `utilities`, `education`, `healthcare`, `other` |
| `rate_unit`              | `percent`, `points_per_sar`, `miles_per_sar`                                                                                                                                                      |
| `cap_period`             | `per_transaction`, `monthly`, `quarterly`, `yearly`                                                                                                                                               |
| `source_type`            | `html`, `pdf`                                                                                                                                                                                     |
| `user_role`              | `user`, `admin`                                                                                                                                                                                   |
| `pending_request_kind`   | `new_card`, `field_change`, `withdrawal`                                                                                                                                                          |
| `pending_request_status` | `pending`, `approved`, `rejected`, `failed_validation`                                                                                                                                            |
| `crawl_run_status`       | `running`, `succeeded`, `failed`, `aborted_guard`                                                                                                                                                 |
| `crawl_trigger`          | `manual`, `scheduled`                                                                                                                                                                             |
| `discovery_stage`        | `sitemap`, `heuristic`, `ai`                                                                                                                                                                      |
| `discovery_decision`     | `candidate`, `rejected`, `pending`                                                                                                                                                                |

The plan names reward type and spending category as enums but does not list their values; the values above are a first cut. Adding a value is a one-line migration (`ALTER TYPE ... ADD VALUE`); removing one is not, so add carefully.

## Withdrawal (three consecutive absences)

Each crawl run that does not find a published card increments `card.consecutive_absences`; finding it resets the counter to `0` and sets `last_seen_at`. When the counter reaches **3**, the pipeline opens a `pending_request` with `kind = withdrawal`. The card stays published until an admin approves; approval sets `status = archived` and `archived_at` (S-36, S-51). A run stopped by the collapse guard (`aborted_guard`) must not touch the counters.

## Indexes for the catalogue filters

`card`: `status`, `(status, reward_type)`, `(status, bank_id)`, `(status, sharia_compliant)`, `(status, min_monthly_income)`, `network`, plus the identity indexes. `fee`: `annual_fee`. `reward_tier`: `(spending_category, rate)` and `(reward_type, rate)` for "sort by reward rate".

**The catalogue runs in SQL (SFT-47).** Search, filters, sort, count and paging all happen in `packages/db/src/catalogue.ts`, so a request reads one page of cards however large the catalogue grows. The migration `20261205150000_catalogue_performance` adds four things Prisma cannot describe, so they are not in `schema.prisma` (`prisma migrate diff` reports no drift):

- the `pg_trgm` extension;
- `public.sift_search_normalize(text)`: the SQL twin of `normalizeSearch` in apps/web `lib/search.ts` (NFC, Arabic combining marks removed, lower case);
- `card_translation_name_search_idx`: a trigram GIN index on `sift_search_normalize(name)`, for `LIKE '%term%'` name search;
- the ICU collations `public.sift_sort_ar` and `public.sift_sort_en`, which match the `Intl.Collator(locale, { sensitivity: "base", numeric: true })` order the catalogue used before.

`apps/web/lib/catalogue-db.test.ts` checks, against real PostgreSQL in CI, that the SQL catalogue returns exactly what the old in-memory one did on 300 synthetic cards, and that no filter or sort needs a sequential scan of a table that grows with the catalogue. PGlite (the email tests, `auth:preview`) loads `pg_trgm` but ignores ICU collation options, so alphabetical order there can differ slightly from production.

## Working with the schema

```bash
cp packages/db/.env.example packages/db/.env   # then set DATABASE_URL
pnpm db:deploy                                 # apply existing migrations (prisma migrate deploy) — use this to set up a database
pnpm db:generate                               # regenerate the client (pnpm build does this too)
pnpm db:studio                                 # browse the data
pnpm db:seed                                   # load the dev seed (wipes the database; see SEED.md)

# Only when you change schema.prisma:
pnpm db:migrate --name <change>                # prisma migrate dev: creates a new migration and applies it;
                                               # it may ask to reset the database if it detects drift
```

Never edit a migration that has been merged; add a new one.
