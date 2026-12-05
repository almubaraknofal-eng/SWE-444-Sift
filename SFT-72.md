# SFT-72: extraction-to-change-review integration

Based on main `89e5e0f`, reusing the review UI from `9dae75c`. SFT-66 identity
matching and SFT-71 canonical diffing are both on this base. No new migration is
needed: the version-1 pending payload gains optional `changeReview` metadata.

The real recorder captures the published baseline and canonical changed fields.
The admin queue at `/en/admin/changes` (also `/ar/admin/changes`) shows only that
diff, including keyed spend bands and whole added/removed reward tiers. Existing
version-1 requests without the metadata are supported. The ordinary request
detail redirects valid field-change drafts to this review.

Each field can be accepted or rejected independently. Saving preserves decisions
and returns a new optimistic token. Applying writes only accepted values, their
audit/provenance records, and the verification timestamp, in one serializable
transaction. Rejecting all touches no card data. Conflicting or invalid combined
decisions are refused. Conditions and prose update only the extraction language.

Both wholly rejected requests and rejected fields inside a partially approved
request are suppressed by source content hash and canonical old/new proposal.
A changed source can raise them again. Suppression is performed in the real
recorder, not just hidden by the UI.

## Local preview

From this worktree:

```powershell
pnpm install --frozen-lockfile
pnpm -r --filter @sift/schema --filter @sift/db --filter @sift/ingest build
node apps/web/scripts/change-review-preview.mjs
```

Open <http://127.0.0.1:3192/en/admin/login>. Sign in with `admin@sift.local`
and `sift-dev-password`, then open **Change reviews**. These credentials and all
data are disposable. The helper uses an in-memory PostgreSQL-compatible database
on port 55572 and refuses production mode; it overrides caller database/auth
settings. Existing previews on other ports are unaffected.

Two requests are generated through the actual extraction/recording entry point:

1. Accept the annual-fee change, reject the minimum-income change, and decide the
   tier change. Apply decisions. Follow **View published card**: only accepted
   changes appear and **Last verified** advances.
2. Reject every field in the other request. Apply decisions. Its public figures
   and verification date stay unchanged.
3. Before applying either request, try **Save progress**, reload, and resume.
   Repeat using `/ar/admin/changes` for the Arabic layout.

Stop this helper and restart it to reset its fixtures. Never point the tests at
the existing combined preview or a shared database.

## Checks

```powershell
pnpm --filter @sift/web exec vitest run lib/admin/change-review.integration.test.tsx lib/admin/change-action.test.ts
pnpm test
pnpm check
```

The integration suite automatically creates, migrates and closes its own PGlite
database. It supplies stored page/model responses through `extractAndRecord` and
the real `recordExtraction`; no model credentials, bank access or teammate branch
is required. It covers mixed decisions, public rendering/date, reject-all,
same-source suppression and changed-source re-raising, tier structure and spend
bands, locale preservation, save/resume, invalid combinations, precision, stale
requests, concurrency, audit rows and older version-1 payloads.

Browser tests use only the separate preview above:

```powershell
$env:SIFT_AUTH_E2E_URL = 'http://127.0.0.1:3192'
$env:SIFT_AUTH_TEST_DATABASE_URL = 'postgresql://postgres:postgres@127.0.0.1:55572/sift_auth_spike_test?schema=public&connection_limit=1&pgbouncer=true'
pnpm --filter @sift/web exec playwright test --config=playwright.auth.config.ts admin-change-review.spec.ts
```

The general suite retains its existing opt-in PostgreSQL checks; CI runs those
against PostgreSQL 16. SFT-72's new disposable integration checks run by default.
