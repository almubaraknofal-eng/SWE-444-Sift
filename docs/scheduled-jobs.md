# SFT-77 (K-13): Scheduled jobs and cron on the hosting platform

How Sift re-checks banks on a schedule (S-48, FR16) and why it is built this way.

## Why the scheduler is not on Vercel

A crawl of one bank takes minutes. It waits 2 s between requests to the same host (`MIN_HOST_DELAY_MS`), can render pages in Chromium, and calls the model once per card page. A serverless function is started by a request and killed when that request times out. Even with a long timeout, a function cannot hold a browser between invocations or be trusted to finish a long crawl. So the web app (Vercel) never crawls. A separate long-lived worker on Railway (`apps/ingest`, `docs/deploy.md`) does. It serves no HTTP, so there is no request to time out.

## Cron, in the process

The worker runs an in-process scheduler (`croner`). `INGEST_CRON` is a five-field cron expression in UTC; the default is `0 * * * *`, the top of every hour:

```
┌ minute (0)   ┌ hour (*)   ┌ day of month (*)   ┌ month (*)   ┌ day of week (*)
0              *            *                    *             *
```

Each tick does not crawl everything. It asks which banks are due (`isBankDue` in `crawl-job.ts`): a bank is due when its last run started at least `crawl_cadence_days` ago (default 7, per bank). Cadence lives in the database, so it can differ per bank without a redeploy.

## Staggering

If every bank fell due on the same night, they would all crawl in one tick. Each tick therefore crawls at most `INGEST_MAX_BANKS_PER_TICK` banks (default 1), longest-waiting first. Three banks that fall due together run an hour apart, and each then keeps its own weekly slot. Tested in `crawl-job.test.ts`: "banks due together are staggered".

## Never two runs at once

There are three layers, from cheapest to strongest:

1. **In the process.** `createJobRunner` skips a tick while the previous job is still running (`tick.skipped`).
2. **Across processes.** During a redeploy, Railway briefly runs the old and new containers together. `isBankDue` treats a bank whose last run is still `running` as not due.
3. **In the database.** `startCrawlRun` opens the run, and the partial unique index `crawl_run_one_running_per_bank` refuses a second `running` row for a bank, even if two workers race past the check. A run still `running` after 6 h belongs to a worker that died. It is closed as `failed` ("Abandoned…") and a new run starts.

## Logging and alerting

The worker writes one JSON object per line to stdout, which Railway's log view keeps:

- **Normal events:** `banks.checked` (which banks were due and why), `bank.finished` (counts), `discovery.finished`.
- **Failures:** `bank.failed` (error and stack), and `run.failed` from the runner.
- **Run records:** each run is also kept in `crawl_run`, with counts and every error alongside its URL (S-29). The administrator can therefore tell "the bank changed" from "the crawler broke".
- **Alerting:** set a Railway log alert on `"level":"error"` for the `ingest-worker` service.

## Showing it fires in production (FR16)

1. In Railway, open `ingest-worker` → Deployments → Logs.
2. At the top of the hour you should see `run.started` → `banks.checked` → `bank.finished` → `run.completed`.
3. In the database, `select bank_id, trigger, status, started_at, finished_at, pages_fetched, candidates_found, requests_created, error_count from crawl_run order by started_at desc;` shows one row per run, with `trigger = scheduled`.

For a demo there is no need to wait a week: set the bank's `crawl_cadence_days` to 1, or run once by hand with `node dist/main.js --once`. That records the same run.
