# Deploying Sift

Owner: **Abdullah (Lane A)**. Linear: [SFT-9](https://linear.app/swe444sift/issue/SFT-9) (web), [SFT-52](https://linear.app/swe444sift/issue/SFT-52) and [SFT-53](https://linear.app/swe444sift/issue/SFT-53) (worker).

Sift is deployed as two services that share only the database:

- the public **web app** (`apps/web`) on **Vercel**, with its Postgres database on Neon: everything up to [Keeping Actions minutes under control](#keeping-actions-minutes-under-control);
- the **ingestion worker** (`apps/ingest`) on **Railway**, a long-running process that crawls on a schedule: [Worker (Railway)](#worker-railway).

The web app never crawls; the worker never serves a page.

## Decisions

### Web host: Vercel

Next.js is Vercel's own framework, so App Router, the `proxy.ts` locale redirect, static generation and preview URLs work without adapters. The free Hobby plan is enough for a course project. The repo is a pnpm monorepo, so the Vercel project uses **Root Directory `apps/web`** and `apps/web/vercel.json` builds the web app together with the workspace packages it imports (`pnpm --filter @sift/web... run build` builds `@sift/schema` first, then `next build`).

### How "deploy when CI passes" works

Vercel normally deploys on every push, whether or not CI passed. We want the opposite, so:

- `apps/web/vercel.json` sets `git.deploymentEnabled: false`, which turns off Vercel's own Git auto-deploy.
- `.github/workflows/deploy.yml` is triggered by `workflow_run` when the real CI workflow (`ci`, `.github/workflows/ci.yml`: `pnpm check`, tests, migrations against a throwaway Postgres) **completes successfully** for a commit. It then builds and deploys that exact commit with the Vercel CLI: a **Preview** deployment when CI passed on a pull request from this repository (fork PRs never get the token), and a **Production** deployment when CI passed on a push (merge) to `main`. If CI fails, nothing deploys. `workflow_dispatch` on `main` allows a manual production redeploy.
- `workflow_run` only fires once `deploy.yml` is on the default branch, so nothing deploys until this PR and the CI PR are both merged to `main`.
- The Vercel token is set only on the two deploy jobs. The preview job still builds PR code with the token present, so the token should be scoped to this Vercel account and nothing else.

Why not the simpler options:

- **GitHub required status checks** would block merging until CI passes, but they need branch protection or rulesets, which GitHub does not offer on a free plan for private repos. They also gate the merge, not the deploy.
- **Vercel's "Ignored Build Step"** can skip a build, but it runs before or alongside CI and can't wait for the result.
- **Vercel Hobby and private repos:** Hobby has no team collaboration on private repos, so Vercel can block deployments of commits written by people other than the account owner, and on this team that means most merges (a squash merge on `main` is authored by the PR's author). **Untested assumption:** deploying with the CLI under Abdullah's token avoids that block. It may not, because the CLI sends the checked-out commit's git metadata, and Vercel community reports describe CLI deploys blocked the same way. Checklist step 11 tests this before we rely on it.

If the team would rather use Vercel's Git integration (for example after making the repo public), delete the `git` block from `vercel.json`, set the env var `ENABLE_EXPERIMENTAL_COREPACK=1` in Vercel so it uses the pinned pnpm, and remove the deploy jobs from the workflow. With that setup Vercel deploys even when CI is red.

### Database: Neon (recommended) or Supabase

|                                             | **Neon** (recommended)                                                                                                                                                                                         | Supabase                                                                                                         |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| What it is                                  | Serverless Postgres only                                                                                                                                                                                       | Postgres plus auth, storage, realtime                                                                            |
| Free tier (check at sign-up; limits change) | ~0.5 GB per project and a monthly compute-hours cap (compute is suspended until the next month if exceeded); compute sleeps after ~5 min idle and wakes on the next query (a short delay on the first request) | ~500 MB; the whole project is **paused after about a week with no activity** and must be resumed by hand         |
| Pooled URL for the app                      | Same host with `-pooler` in the name                                                                                                                                                                           | Supavisor transaction pooler, port `6543`; Prisma needs `?pgbouncer=true&connection_limit=1` on this URL         |
| Direct URL for migrations                   | Host without `-pooler`                                                                                                                                                                                         | Port `5432` (the direct host may be IPv6-only; use the session pooler from IPv4 networks such as GitHub Actions) |
| Region near Saudi users                     | AWS Frankfurt (`eu-central-1`)                                                                                                                                                                                 | AWS Frankfurt (`eu-central-1`)                                                                                   |
| Vercel fit                                  | Official Vercel integration; can create a database branch per Preview                                                                                                                                          | Works fine, without per-preview branches                                                                         |

**Recommendation: Neon.** We only need Postgres (Prisma handles the schema, and auth is our own), and a database that pauses after a quiet week would take the public site down between Sprints. Neon's sleep-on-idle only adds a short delay to the first request.

**Region:** create the database in **Frankfurt (`eu-central-1`)** unless the provider lists a Gulf region at creation time. `vercel.json` pins the web functions to `fra1` (Frankfurt) so they run next to the database. If you choose a different database region, change `regions` in `apps/web/vercel.json` to the matching Vercel region. What matters most is keeping the function and the database in the same region.

## Environment variables

Never commit real values. They go in Vercel (Project → Settings → Environment Variables) and, for migrations, in GitHub secrets. `apps/web/.env.example` lists them with placeholders.

| Variable               | Preview                                    | Production                                | Secret?                  | Notes                                                                    |
| ---------------------- | ------------------------------------------ | ----------------------------------------- | ------------------------ | ------------------------------------------------------------------------ |
| `NEXT_PUBLIC_SITE_URL` | optional (preview URL)                     | `https://<production-domain>`             | No (shipped to browsers) | No trailing slash. Inlined at build time, so redeploy after changing it. |
| `DATABASE_URL`         | pooled URL of the **preview/dev** database | pooled URL of the **production** database | Yes                      | Needed once SFT-6 (Prisma) lands. Keep `?sslmode=require`.               |
| `AUTH_SECRET`          | random, preview-only                       | random, different from preview            | Yes                      | Needed once accounts land. `openssl rand -base64 32`.                    |

GitHub repository settings (Settings → Secrets and variables → Actions):

| Name                | Kind     | Value                                                                                                              |
| ------------------- | -------- | ------------------------------------------------------------------------------------------------------------------ |
| `VERCEL_TOKEN`      | Secret   | A token from Vercel Account Settings → Tokens (Abdullah's account)                                                 |
| `VERCEL_ORG_ID`     | Secret   | `orgId` from `.vercel/project.json` after `vercel link`                                                            |
| `VERCEL_PROJECT_ID` | Secret   | `projectId` from the same file                                                                                     |
| `PROD_DIRECT_URL`   | Secret   | Production **direct** (non-pooled) DB URL. Used only by the migration step (after SFT-6), passed as `DATABASE_URL` |
| `VERCEL_DEPLOY`     | Variable | `true`. This turns the deploy jobs on. Until it is set they are skipped and CI still runs.                         |

## Checklist (Abdullah, Lane A)

Tick each step in the SFT-9 PR or Linear issue as you go.

1. **Create the Vercel account** with "Continue with GitHub" as `sweabdullah` (Hobby plan).
2. **Give Vercel access to the private repo:** when importing, install the Vercel GitHub App and choose _Only select repositories → SWE-444-Sift_.
3. **Import the project:** Add New → Project → `SWE-444-Sift`.
   - Framework preset: **Next.js**.
   - Root Directory: **`apps/web`**. Leave "Include files outside the root directory" **on**, because the app imports `packages/*`.
   - Leave the build and install commands on their defaults. `apps/web/vercel.json` overrides them.
   - The first deploy from the import screen may run even though Git deploys are off. That's fine.
4. **Set Node.js 22:** Project → Settings → Build and Deployment → Node.js Version → **22.x** (matches `.nvmrc`; `engines` says `>=22`, which could otherwise pick a newer major).
5. **Create the database** (Neon): new project `sift`, Postgres 17 or the current default, region **AWS Frankfurt**. Create two databases or branches: `production` and `preview`. Copy, for each:
   - the **pooled** connection string (Connection pooling **on**) → `DATABASE_URL`
   - the **direct** connection string (pooling off) → the `PROD_DIRECT_URL` GitHub secret (production), or keep it for running migrations against the preview DB by hand. The Prisma schema reads only `DATABASE_URL`, so there is no `DIRECT_URL` variable.
6. **Add the env vars in Vercel** from the table above, setting Preview and Production values separately (untick the other environment when adding each one). Leave Development empty, since local work uses `.env.local`.
7. **Link the repo locally** to get the IDs: in the repo root run `npx vercel@62.0.0 link`, pick the project, and copy `orgId` and `projectId` from `.vercel/project.json`. `.vercel/` is git-ignored, so don't commit it.
8. **Add the GitHub secrets and variable** from the second table. Set `VERCEL_DEPLOY=true` last.
9. **Preview deployments per PR:** open or update any PR. When the `ci` workflow passes, the _Deploy_ workflow runs _Preview deployment_ and its job summary shows the preview URL and commit. A red `ci` run means no deploy.
10. **Production deploys on merge:** merge a PR to `main`. When `ci` passes on `main`, _Deploy_ runs _Production deployment_ and the summary says `Production is now commit <sha> (<url>)`.
11. **Test a teammate-authored merge (Hobby limit):** have a teammate author and squash-merge a small PR, then confirm that _Production deployment_ succeeds and Vercel shows the deployment as Ready, not "Blocked". If it is blocked, pick a fallback and update this doc:
    - start a **Vercel Pro trial** (or Pro) and add the teammates to the Vercel team, or
    - **make the repo public** and switch to Vercel's Git integration (see the paragraph above on switching), or
    - have Abdullah author every merge commit to `main` (merge-commit strategy instead of squash).
12. **Migrations on deploy:** the _Apply database migrations_ step in `.github/workflows/deploy.yml` needs the `PROD_DIRECT_URL` secret. It runs `pnpm --filter @sift/db db:deploy` (`prisma migrate deploy`) against the production DB **after** CI passes and **before** the new code goes live, so code never runs against a schema it doesn't expect. Write migrations to be backward-compatible (add first, remove in a later release) so the old deployment keeps working during the switch and after a rollback. The next step, _Seed the card catalogue_, loads the published cards into an empty production database and does nothing once any bank or card exists (see `packages/db/SEED.md`). Preview builds don't migrate or seed. Run `DATABASE_URL=<preview direct URL> pnpm --filter @sift/db db:deploy` by hand when a PR needs a new schema.
13. **Find which commit is live:** use any of
    - Vercel → Project → Deployments: the deployment marked **Production / Current** shows its commit
    - GitHub → Actions → latest _Deploy_ run on `main` → summary line `Production is now commit <sha>`
    - `npx vercel@62.0.0 inspect <production-url>` prints the deployment's metadata, including the `commit` meta field
14. **Rollback:** in Vercel → Deployments, open the last good production deployment → **Instant Rollback** (on Hobby you may only be able to roll back to the immediately previous one). After a rollback, Vercel stops moving the production domain automatically, so once the fix ships use **Promote** (or undo the rollback) on the new deployment. For anything older, `git revert` the bad commit on a branch, open a PR and merge it. That deploys through the normal path. Rolling back code doesn't roll back the database, so see step 12.
15. **Verify from outside the team network:** on a phone using mobile data (not campus or home Wi-Fi), open `https://<production-domain>/ar`.
    - The page loads, and the Arabic text reads right-to-left.
    - From any terminal: `curl -s https://<production-domain>/ar | grep -o '<html[^>]*>'` should show `lang="ar"` and `dir="rtl"`. `/en` should show `lang="en"` and `dir="ltr"`.
    - Paste the production URL, the commit SHA from step 13 and the curl output into the SFT-9 Linear issue. These are the evidence for its acceptance criteria.

## Keeping Actions minutes under control

The repo is private on GitHub Free, which includes about 2,000 Actions minutes a month (shown as $12.00 on the billing page, resetting on the 1st). A normal round costs about 5 minutes: CI is 1–2 minutes and a deploy about 2. In November 2026 the whole month's allowance went in four days. Seventeen deploy jobs sat at Vercel's "Building…" for 3–6 hours each, which was 97% of usage. All real CI and deploy work that month took about 100 minutes.

Guards now in `.github/workflows/deploy.yml`:

- **Timeouts.** Each job stops after 15 minutes. The Vercel build and deploy steps stop after 8, and the pull, migrate and seed steps after 5. A hung Vercel build now costs at most 15 minutes, not 6 hours.
- **One preview at a time.** All PR previews share the `deploy-preview` group, and a newer preview cancels the older one. Vercel Hobby builds one deployment at a time, so parallel previews only queued there while billing minutes here.
- **Production queues, never cancels.** The `deploy-production` group runs one deploy at a time. A newer one waits, so a deploy is never cut off between "migrate" and "go live".
- **A spending cap on the account.** GitHub → Settings → Billing → **Manage budgets** → an Actions budget with **Stop usage when budget limit is reached** switched on. That is the hard ceiling if everything else fails.

If a deploy takes more than about 5 minutes, open Vercel → Deployments and cancel anything stuck in **Building** or **Queued**. Then re-run the Deploy workflow, or push again.

If CI says _"The job was not started because recent account payments have failed or your spending limit needs to be increased"_, the month's minutes are used up. Check GitHub → Settings → Billing.

## Worker (Railway)

Linear: [SFT-52](https://linear.app/swe444sift/issue/SFT-52) (service and scheduler) and [SFT-53](https://linear.app/swe444sift/issue/SFT-53) (Playwright). The Railway docs quoted below were checked on 29 November 2026.

| Piece                                  | Where                                                                                      |
| -------------------------------------- | ------------------------------------------------------------------------------------------ |
| Worker process and scheduler           | `apps/ingest/src/main.ts` (entry), `runner.ts` (overlap guard), `shutdown.ts` (SIGTERM)    |
| The scheduled job and the crawler seam | `apps/ingest/src/crawl-job.ts`, `apps/ingest/src/crawl.ts` (`runCrawlForBank`, for SFT-49) |
| Image                                  | `apps/ingest/Dockerfile`, built from the repository root, with `.dockerignore`             |
| Railway settings as code               | `.railway/railway.ts`                                                                      |
| Image check in CI                      | `.github/workflows/worker-image.yml`, only on PRs that change the worker's inputs          |

### Decisions

**A long-lived process with an in-process scheduler, not a Railway cron service.** The worker starts once and stays up. Every `INGEST_CRON` tick (default `0 * * * *`, hourly, UTC) it reads the active banks and crawls the ones whose `crawl_cadence_days` have passed since their last `crawl_run`, one bank at a time. It serves no HTTP, so no request timeout applies to it: a crawl takes as long as it takes.

- A Railway cron service would also work (it starts the container on a schedule and the command must exit), and it would cost less while idle. It was not chosen because SFT-52 asks for a long-lived process, because a later "crawl this bank now" button (`crawl_trigger = manual`) needs a process that is already running to pick the request up, and because Railway cron runs at most every 5 minutes, at times that "can vary by a few minutes". If cost ever matters more, the image already has a one-shot mode for that: `node dist/main.js --once` runs one due-banks check and exits (untested as a Railway cron start command).
- **Overlap guard.** If a tick arrives while the previous run is still going, it is skipped and logged (`tick.skipped`, `overlap: true`), not queued. Across processes (for example the old and new container during a redeploy), a bank whose latest `crawl_run` is still `running` and less than 6 hours old is not started again. That second guard only works once the crawler writes `crawl_run` rows (SFT-49).
- **Shutdown.** On SIGTERM the worker stops the scheduler, aborts the running job through an `AbortSignal` (the crawler is expected to stop between pages), waits up to `RAILWAY_DEPLOYMENT_DRAINING_SECONDS − 5 s`, disconnects from the database and exits 0. A second signal, or a hung shutdown, exits 1 at once. Railway's default draining time is **0 seconds** (SIGKILL straight after SIGTERM), so `.railway/railway.ts` sets it to 60. The image starts `node` directly under `tini`, not through `pnpm`, because Railway's Node guide notes that a package manager as the main process swallows SIGTERM.
- **No health endpoint.** Railway healthchecks are optional, are only used to decide when a new deployment may take over, and are "not monitored after the deployment has gone live". The worker has nothing to serve, so it has no HTTP port at all. A crash ends the process, and the restart policy (`ON_FAILURE`, 10 retries) restarts it.
- **Structured logs.** One JSON object per line on stdout with `message` and `level`, which Railway parses, so the log explorer can filter on any field, for example `@event:run.completed` or `@bank:alpha`.

**Playwright browsers are baked into the image (SFT-53).** The Dockerfile starts from `mcr.microsoft.com/playwright:v1.65.1-noble`, which already contains Chromium (plus Firefox and WebKit) in `/ms-playwright` and every system library they need. `apps/ingest` depends on `playwright` (the library, not `@playwright/test`) pinned to exactly `1.65.1`, the same version as the image tag and as `@playwright/test` in `apps/web`, so the lockfile holds one `playwright-core`. Playwright never downloads a browser when it launches: a missing browser is an error. At startup the worker launches Chromium once, renders a `data:` URL and logs `browser.check.ok`, or exits if that fails. **Upgrading Playwright means changing the Dockerfile tag and the `playwright` version in `apps/ingest/package.json` in the same PR.**

- **CI and Vercel never download browsers.** The `playwright` and `@playwright/test` packages have no install script (browsers only arrive through `playwright install`), and pnpm 10 runs install scripts only for the packages listed in `pnpm-workspace.yaml`. So `pnpm install` on CI and on Vercel stays as it was; no `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD` is needed there. The Dockerfile still sets it, so the intent is explicit in the one place that runs Playwright.
- The image's Node is **26** (the Playwright image ships it), while the repo pins 22 for development and CI. `engines` is `>=22`, the worker's code uses nothing version-specific, and the `worker-image` CI job runs the real image. Node 26 no longer bundles corepack, so the Dockerfile installs `pnpm@10.28.0` with npm.

**Railway settings live in `.railway/railway.ts` (Infrastructure as Code), not `railway.json`.** Railway's per-service `railway.json` / `railway.toml` ("Config as Code") is deprecated: "New services cannot opt into Config as Code", and existing files stop being read on 2027-01-01. Its replacement is a TypeScript file applied with the Railway CLI (`railway config plan` / `apply`). Railway does not read it during deploys, so the settings take effect when someone applies it. The `railway` SDK it imports is a root dev dependency.

**Plan: Hobby ($5 a month, $5 of usage included).** The Free plan cannot run this worker: Free services "sleep after 5 to 10 minutes without outbound traffic and wake on the next request", and the worker has no incoming requests to wake it, so it would miss its schedule. Free's $1 a month also covers only about 100 MB of RAM around the clock. The 30-day trial does not sleep services and is enough to demonstrate SFT-52 and SFT-53, but the worker stops when the trial ends. Free and Trial also cap images at 4 GB; the Playwright base image is about 1 GB compressed.

**Migrations stay with the web deploy.** The worker never runs `prisma migrate`. `deploy.yml` applies migrations with the production direct URL before each web production deploy (checklist step 12). Railway may start the new worker before or after that step, which is one more reason to keep migrations backward-compatible (add first, remove in a later release).

**Independent redeploys.** The two services share nothing except the database.

- A push to `main` that only changes `apps/web/**` (or `docs/**`) matches none of the worker's watch patterns (`/apps/ingest/**`, `/packages/**`, `/package.json`, `/pnpm-lock.yaml`, `/pnpm-workspace.yaml`, `/tsconfig.base.json`, `/.dockerignore`), so Railway skips it. A dependency change for the web app still touches `pnpm-lock.yaml` and rebuilds the worker, which is harmless.
- In the other direction, `deploy.yml` redeploys the web app after **every** green `ci` run on `main`, including worker-only changes, because `workflow_run` has no path filter. That rebuilds the same web code and does not touch Railway. It is left as it is: the migration step rides on that deploy, and a `packages/db` change must reach it.
- Redeploying, restarting or rolling back the worker on Railway does not involve Vercel, and the reverse is also true.
- With **Wait for CI** on, Railway waits until every GitHub Actions workflow on the commit has finished and skips the deploy if one failed. On `main` that includes the web _Deploy_ workflow, so a failed Vercel deploy also skips that commit's worker deploy. Redeploy the worker by hand if that happens.

### Environment variables (Railway → `ingest-worker` → Variables)

| Variable                              | Value                                                                                    | Secret?          |
| ------------------------------------- | ---------------------------------------------------------------------------------------- | ---------------- |
| `DATABASE_URL`                        | The **production pooled** Neon URL: the same value as Vercel's Production `DATABASE_URL` | Yes, **seal it** |
| `INGEST_CRON`                         | `0 * * * *` (set by `.railway/railway.ts`)                                               | No               |
| `INGEST_SMOKE_MINUTES`                | Only while demonstrating SFT-52: `10`. Delete it afterwards                              | No               |
| `INGEST_RUN_ON_START`                 | Optional, `true` to check for due banks right after each deploy                          | No               |
| `INGEST_BROWSER_CHECK_ON_START`       | Optional, default `true`                                                                 | No               |
| `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` | Set by Railway from the draining time (60)                                               | No               |

`apps/ingest/.env.example` documents the same variables with placeholders. The worker needs no GitHub secret and no Vercel setting.

### Setup checklist (Abdullah)

1. **Create the account:** railway.com → **Login → GitHub** as `sweabdullah`. Choose the **Hobby** plan (or start on the 30-day trial and upgrade before it ends; see Plan above).
2. **Install the CLI** (version 5.42.1 or newer, which the IaC SDK requires): `npm i -g @railway/cli`, then `railway --version` and `railway login`.
3. **Create an empty project and link the repo:** in the repository root run `railway init --name sift`. This creates the project and links this directory to it (the link is stored outside the repo).
4. **Give Railway access to the repo:** install the [Railway GitHub App](https://github.com/apps/railway-app) on `sweabdullah` with _Only select repositories → SWE-444-Sift_. (Railway also offers this the first time a service needs the repo.) Autodeploy needs a project member with access to the repo, which you are.
5. **Create the service from code:** on an up-to-date `main`, run `pnpm install`, then `railway config plan`. Expect exactly `+ Create service ingest-worker` and nothing to change or destroy. Then `railway config apply` and confirm. This sets the GitHub source (`main`, Wait for CI on), the Dockerfile builder and path, the watch paths, one replica, the restart policy, serverless off and the 60 s draining time.
6. **Set the database URL:** dashboard → project `sift` → `ingest-worker` → **Variables** → **New Variable** `DATABASE_URL` = the production pooled Neon URL (copy it from Vercel → Settings → Environment Variables → Production, or from Neon). Then use the variable's 3-dot menu → **Seal**. Click **Deploy** on the staged changes.
7. **Region (optional, Hobby only):** `ingest-worker` → Settings → Deploy → Regions → **EU West (Amsterdam)**, the closest Railway region to the Frankfurt database.
8. **Check the settings landed:** `ingest-worker` → Settings shows Source repo `sweabdullah/SWE-444-Sift`, branch `main`, **Wait for CI** on, Root Directory empty, Builder **Dockerfile** with path `apps/ingest/Dockerfile`, the watch paths listed above, Serverless off, restart **On Failure** (10), draining 60 s, no healthcheck, no custom start command, no public domain. Don't generate a domain: the worker has nothing to serve.
9. **First deploy:** if nothing deployed yet, press `Cmd/Ctrl + K` → **Deploy Latest Commit**. The build log should say it is using the Dockerfile. The first build pulls the Playwright image and takes a few minutes.

If `railway config apply` refuses or behaves differently from step 5, make the same settings by hand: **New → GitHub Repo → SWE-444-Sift**, then set everything listed in step 8 in the service's Settings (the Dockerfile path can also be given as the service variable `RAILWAY_DOCKERFILE_PATH=apps/ingest/Dockerfile`), and add the variables from the table. Don't mix the two approaches afterwards: a later `railway config apply` resets settings to what `.railway/railway.ts` says, and deletes resources it does not declare.

### Verifying the acceptance criteria

Watch logs in the dashboard (`ingest-worker` → Deployments → View logs) or with `railway logs` (`railway logs --filter "@event:browser.check.ok"` filters).

1. **SFT-53: the deployed worker launches a browser without downloading binaries.** In the deploy logs of any deployment, find `"event":"browser.check.ok"` with `"title":"Sift browser check"`, `"browsersPath":"/ms-playwright"` and a `browserVersion`. Nothing between container start and that line downloads anything: a missing browser fails the launch (`browser.check.failed`, and the container exits), it never fetches one. To run it again by hand: `railway ssh -- node /app/apps/ingest/dist/browser-check.js` (the first `railway ssh` asks you to register an SSH key). The `worker-image` CI job proves the same thing on every worker PR, with the container's network switched off (`docker run --network none`).
2. **SFT-52: a long-lived process with no request timeout.** The log shows `worker.started` with the schedule and `nextRun`, then a `run.started` / `banks.checked` / `run.completed` group at each tick, from the same `deploymentId`, hour after hour. The deployment stays **Active** with no restarts.
3. **SFT-52: a ten-minute crawl completes on the worker.** Add the variable `INGEST_SMOKE_MINUTES=10` and deploy. Right after `worker.started` the worker runs the smoke job through the same runner a crawl uses: `smoke.started`, a `smoke.heartbeat` every 30 s (`elapsedS` 30 … 600), then `smoke.completed` and `run.completed` with `durationMs` ≈ 600000. A scheduled tick that falls inside those ten minutes is logged as `tick.skipped` with `overlap: true`, which also shows the overlap guard. Delete the variable afterwards and deploy again. To run it without redeploying: `railway ssh -- node /app/apps/ingest/dist/smoke-long.js --minutes 10`.
4. **SFT-52: either service can be redeployed without affecting the other.**
   - Worker → web: note the time of the latest Vercel production deployment, then on Railway use the latest deployment's 3-dot menu → **Redeploy**. In the old deployment's log you see `shutdown.started` → `scheduler.stopped` → `shutdown.complete` (`exitCode: 0`); the new one logs `browser.check.ok` and `worker.started`. Vercel shows no new deployment and `https://<production-domain>/ar` keeps working throughout.
   - Web → worker: re-run the _Deploy_ workflow on `main` (`workflow_dispatch`). When Vercel's new production deployment is live, the Railway deployment is unchanged: same deployment, still Active, no new `worker.started` line.
   - Path filter: merge a PR that only changes `apps/web/**` or `docs/**`. no new worker deployment appears on Railway.

Paste the log lines (or screenshots) and the deployment IDs into SFT-52 and SFT-53.

### Rollback

- **Bad worker deploy:** `ingest-worker` → Deployments → a previous successful deployment's 3-dot menu → **Rollback**. Railway restores that deployment's image and variables. Then `git revert` the bad commit through a PR, as for the web app.
- **Stop the worker now** (for example, a bank asks us to stop): `railway down` removes the most recent deployment (or use the active deployment's 3-dot menu in the dashboard). Nothing else depends on it; the web app keeps working. Start it again with **Deploy Latest Commit** or a redeploy.
- Rolling back the worker does not roll back the database, and the worker never changes the schema.
