# Operations runbook

What to do when something needs doing in production: deploy, roll back, rotate a key, re-run a crawl, act on a suspect run. How the system is built and why is in [`deploy.md`](deploy.md); this page is the steps.

| Piece            | Where                                   | Who can change it                     |
| ---------------- | --------------------------------------- | ------------------------------------- |
| Web app          | Vercel, deployed by GitHub Actions      | anyone who can merge to `main`        |
| Ingestion worker | Railway service `ingest-worker`         | Railway project members               |
| Database         | Neon (Frankfurt), one production branch | Neon project members                  |
| AI extraction    | OpenRouter (any OpenAI-compatible API)  | whoever holds the OpenRouter key      |
| Email            | Resend                                  | Resend team members (`docs/email.md`) |

---

## Deploy

**Web app.** Merge a pull request into `main`. The `ci` workflow runs; when it passes, the deploy workflow applies database migrations (`prisma migrate deploy` with `PROD_DIRECT_URL`), runs the catalogue seed (a no-op once data exists) and deploys to Vercel production. Nothing else to do. Check:

1. GitHub → Actions → the _Deploy_ run on your merge commit is green.
2. Open `https://<production-domain>/ar` and `/en`. Both load and show the catalogue.

To redeploy without a code change: GitHub → Actions → _Deploy_ → **Run workflow** on `main`.

**Worker.** Railway redeploys `ingest-worker` by itself when a merge to `main` changes `apps/ingest/**`, `packages/**` or the lockfile, after CI passes. Check in the deploy log (Railway → `ingest-worker` → Deployments → View logs, or `railway logs`):

1. `browser.check.ok` (Chromium launches),
2. `worker.started` with `cron` and `nextRun`.

To redeploy by hand: the latest deployment's 3-dot menu → **Redeploy**, or `Cmd/Ctrl + K` → **Deploy Latest Commit**.

**Migrations** run only in the web deploy, never in the worker. A migration that must land before new worker code: merge it first (its own PR), check the _Deploy_ run applied it, then merge the worker change.

## Roll back

- **Web:** Vercel → Deployments → the last good production deployment → **Promote to Production** (instant). Then `git revert` the bad commit in a PR so `main` matches.
- **Worker:** Railway → `ingest-worker` → Deployments → a previous good deployment's 3-dot menu → **Rollback**. Then revert in a PR.
- **Database:** migrations are not rolled back automatically. Write a new forward migration that undoes the change. For lost data, use Neon → Branches → **Restore** to a point in time (it keeps a history window; restore into a new branch first and compare before touching production).
- **Stop the worker now** (for example, a bank asks us to stop crawling): Railway → the active deployment's 3-dot menu → **Remove**, or `railway down`. The web app keeps working. To stop crawling a single bank instead, set `bank.active` to false. There is no admin control for this yet, so use Neon → SQL Editor on the production branch: `UPDATE bank SET active = false WHERE slug = 'riyad-bank';` (set it back to `true` to resume). Its published cards stay public.

## Rotate a key

Generate new values with `openssl rand -base64 32` where a random secret is needed. Change the value in the host first, then redeploy, then revoke the old one. Never paste a key into a PR, an issue or a chat.

| Secret                                    | Where it lives                                                         | Steps                                                                                                                                                                                                                                                      | Effect while rotating                                                                      |
| ----------------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `EXTRACTOR_API_KEY`                       | Railway → `ingest-worker` → Variables (sealed)                         | 1. OpenRouter → Keys → **Create key** (set the credit limit, see [`ai-provider.md`](ai-provider.md)). 2. Replace the Railway variable, keep it sealed, **Deploy**. 3. Check the next run has no `extraction:` errors. 4. Delete the old key in OpenRouter. | None. A crawl that started with the old key finishes; failures land in the run's errors    |
| `DATABASE_URL` (Neon)                     | Vercel (Preview, Production), Railway, GitHub secret `PROD_DIRECT_URL` | 1. Neon → Roles → the app role → **Reset password**. 2. Update the pooled URL in Vercel Production and Railway, and the direct URL in GitHub `PROD_DIRECT_URL`. 3. Run the _Deploy_ workflow; redeploy the worker.                                         | The site and worker fail database calls until both are redeployed: do it in one sitting    |
| `AUTH_SECRET`                             | Vercel (Preview and Production differ)                                 | 1. Set the new value in Vercel Production. 2. Run the _Deploy_ workflow.                                                                                                                                                                                   | Signed cookies issued with the old secret stop verifying: people may need to sign in again |
| `CRON_SECRET`                             | Vercel                                                                 | 1. Set the new value. 2. Redeploy. Vercel Cron sends the new value automatically.                                                                                                                                                                          | None                                                                                       |
| `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET` | Vercel                                                                 | See [`email.md`](email.md): create the new key or roll the webhook secret in Resend, set it in Vercel, redeploy, revoke the old one.                                                                                                                       | Emails are logged instead of sent if the key is missing                                    |
| `VERCEL_TOKEN`                            | GitHub → Settings → Secrets → Actions                                  | 1. Vercel → Account Settings → Tokens → **Create**. 2. Replace the GitHub secret. 3. Re-run _Deploy_. 4. Delete the old token.                                                                                                                             | Deploys fail until replaced                                                                |

If a key may have leaked, rotate it first and investigate after.

## Re-run a crawl

The worker crawls each active bank on its own: every hour it checks which banks are due (their `crawl_cadence_days` have passed since their last run) and crawls at most `INGEST_MAX_BANKS_PER_TICK` of them. See [`scheduled-jobs.md`](scheduled-jobs.md).

**Crawl one bank now**, due or not (find the slug in **Admin → Banks**):

```bash
railway ssh -- node /app/apps/ingest/dist/main.js --bank riyad-bank
```

It runs in the deployed container, with its variables, records a run with trigger `manual`, logs `manual.finished`, and exits. It is refused (`skipped`, "already running") if a crawl of that bank is in progress: one bank never has two crawls at once. Ctrl+C stops it between requests and records the run as failed.

**Check all due banks once** (what the hourly tick does): `railway ssh -- node /app/apps/ingest/dist/main.js --once`.

**Locally**, against your own database: `pnpm build`, then `DATABASE_URL=… node apps/ingest/dist/main.js --bank <slug>`. Without `EXTRACTOR_BASE_URL` and `EXTRACTOR_MODEL` it crawls and discovers but extracts nothing. Chromium must be installed (`pnpm --filter @sift/ingest exec playwright install chromium`).

Then open **Admin → Crawl runs** to see the run, its counts against the previous successful run and every error with its URL. New and changed cards are in **Admin → Requests**.

## When a run is marked suspect

A drop of at least 40% in card pages found, compared with the bank's last successful run, closes the run as **Suspect: stopped by the guard** (`aborted_guard`) and logs `run.suspect` at error level. Incomplete coverage also triggers the guard. The recorded reason can identify a crawl limit, unresolved classification, a robots exclusion, or a terminal fetch or render failure. The first trustworthy positive run after a missing or zero baseline establishes a baseline for later absences. Suspect and failed runs leave verification and absence counters untouched. A successful run commits its final status, those observations, and any withdrawal requests in one transaction.

1. **Admin → Crawl runs → the run.** Compare pages fetched and card pages found with the previous run, and read the errors.
2. Open the bank's card-listing page in a browser.
   - **The site is broken or blocking us** (errors are mostly HTTP 403/429/5xx or `render_timeout`): do nothing; the next scheduled run tries again. If it keeps happening, check `docs/crawling-policy.md` and contact the bank.
   - **The site moved its card pages** (the listing works but the URLs changed): update the bank's entry URLs, then re-run the crawl for that bank. **Admin → Banks** can register a bank but not yet edit one, so change them in Neon → SQL Editor, in the `bank_entry_url` table (`bank_id`, `url`, `locale`).
   - **The bank really dropped many cards:** the guard stops this on purpose. Re-run the crawl; each later run compares against the last _successful_ run, so the guard keeps tripping until an administrator handles the cards by hand in **Admin → Cards** (archive what is gone).

## Withdrawal requests

A published card whose page is missing from three successful runs in a row gets a **Possible withdrawal** request in **Admin → Requests**. Nothing is archived until an administrator decides:

- **Approve** if the bank's site no longer offers the card. The card is archived and leaves the public catalogue at once.
- **Reject** (with a reason) if the card is still offered, for example its page moved. The card stays published and its absence count resets. If the page moved, confirm the move in **Admin → Card URL matches** once a run has proposed it, or fix the bank's entry URLs (see above).

## Useful log events

Filter Railway logs with `railway logs --filter "@event:<name>"`.

| Event                                  | Meaning                                                      |
| -------------------------------------- | ------------------------------------------------------------ |
| `worker.started`                       | Worker is up; shows the schedule and the next run            |
| `banks.checked`                        | A tick looked at the banks; shows which were due             |
| `discovery.finished`                   | A crawl found its candidate card pages                       |
| `cards.reconciled`                     | Cards refreshed, changed, absent; withdrawal requests raised |
| `run.suspect`                          | The guard stopped a run (see above)                          |
| `run.completed` / `run.failed`         | A tick finished                                              |
| `manual.finished` / `manual.failed`    | A `--bank` run finished                                      |
| `worker.fatal`, `browser.check.failed` | The worker could not start; the deployment restarts it       |
