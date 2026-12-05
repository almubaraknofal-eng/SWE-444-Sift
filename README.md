# Sift

A bilingual (Arabic / English) public catalogue of credit cards from Saudi banks, in which every figure on the page traces back to the bank that published it.

SWE 444 — Software Construction Laboratory · King Saud University · 2026/2027 Semester 1
Backlog and Sprint plan: **Linear** workspace `swe444sift`, team **Sift** (issues `SFT-…`).

---

## Run it locally

You need **Node 22** (see `.nvmrc`), **pnpm 10** (`corepack enable` installs the pinned version) and **PostgreSQL 16**. The easiest Postgres is Docker:

```bash
docker run -d --name sift-pg -p 54329:5432 -e POSTGRES_USER=sift -e POSTGRES_PASSWORD=sift -e POSTGRES_DB=sift postgres:16
```

Then, from a fresh clone:

```bash
git clone https://github.com/sweabdullah/SWE-444-Sift.git
cd SWE-444-Sift
pnpm install

# 1. Database: point Prisma at it, create the tables, load the development data
cp packages/db/.env.example packages/db/.env
#    edit packages/db/.env: DATABASE_URL="postgresql://sift:sift@localhost:54329/sift?schema=public"
pnpm db:deploy
pnpm db:seed          # wipes and reloads: 4 banks, 8 published cards, 2 users (see packages/db/SEED.md)

# 2. Build everything once
pnpm build

# 3. Web app
cp apps/web/.env.example apps/web/.env.local
#    edit apps/web/.env.local: uncomment DATABASE_URL (same URL as above, without ?sslmode=require)
#    and AUTH_SECRET (any long random string: openssl rand -base64 32)
pnpm --filter web dev
```

Open http://localhost:3000. `/` redirects to the Arabic site; `/en` is English. The seed creates two accounts, both with the password `sift-dev-password` (local only):

| Account            | Role          | Try                                       |
| ------------------ | ------------- | ----------------------------------------- |
| `user@sift.local`  | Visitor       | Sign in, save cards to the shortlist      |
| `admin@sift.local` | Administrator | `/en/admin`: cards, banks, requests, runs |

Emails (verification, digest) are printed in the dev server's terminal instead of sent while `RESEND_API_KEY` is unset.

**The ingestion worker (optional).** It crawls banks, so it needs Chromium and network access:

```bash
pnpm --filter @sift/ingest exec playwright install chromium
export DATABASE_URL="postgresql://sift:sift@localhost:54329/sift?schema=public"
node apps/ingest/dist/main.js --bank riyad-bank   # crawl one seeded bank now, then exit
```

Without `EXTRACTOR_BASE_URL` and `EXTRACTOR_MODEL` it crawls and discovers card pages but extracts nothing; see `apps/ingest/.env.example` and [`docs/ai-provider.md`](docs/ai-provider.md).

**Tests.** `pnpm test` runs every package's tests. Tests that need a database are skipped unless `DATABASE_URL` is set (and, for `apps/web`, `SIFT_TEST_DATABASE=1`); point them at a throwaway database, because they write to it.

**Something wrong?** `pnpm build` failing on a fresh clone means the environment is off (Node or pnpm version). A Prisma `P1001` error means Postgres isn't reachable at the URL in `packages/db/.env`. The seed refuses any host other than `localhost` on purpose.

### Operating it

- [`docs/runbook.md`](docs/runbook.md): deploy, roll back, rotate a key, re-run a crawl, act on a suspect run or a withdrawal request.
- [`docs/deploy.md`](docs/deploy.md): how hosting is set up, and why.
- [`docs/demo-script.md`](docs/demo-script.md): the 15-minute final demo, covering all sixteen functional requirements.

### Commands

| Command                  | What it does                                                                            |
| ------------------------ | --------------------------------------------------------------------------------------- |
| `pnpm build`             | Builds every package, in dependency order                                               |
| `pnpm lint`              | ESLint over the whole repo, then `lint:logical` (bans left/right utilities in apps/web) |
| `pnpm format`            | Rewrites files with Prettier                                                            |
| `pnpm format:check`      | Fails if any file isn't Prettier-formatted                                              |
| `pnpm typecheck`         | Strict TypeScript check of every package                                                |
| `pnpm check`             | Format check → lint → build (CI also runs tests and migrations)                         |
| `pnpm --filter web dev`  | Runs the web app at http://localhost:3000 (`/` redirects to `/ar`)                      |
| `pnpm --filter web test` | Vitest unit tests for apps/web                                                          |

Run `pnpm check` before you open a pull request.

**Scheduled re-checks (SFT-70).** See [`docs/scheduled-jobs.md`](docs/scheduled-jobs.md) for how the worker's cron decides which banks are due, staggers them and never runs two crawls of one bank.

**Card extraction (SFT-56).** The provider decision and budget are in [`docs/ai-provider.md`](docs/ai-provider.md), and how structured output works is in [`docs/llm-structured-output.md`](docs/llm-structured-output.md). Zod is covered in [`docs/zod-learning.md`](docs/zod-learning.md).

**Vitest unit testing (SFT-83).** Add a fixture-backed normalisation test and run it locally. [Vitest learning guide](docs/vitest-learning.md)

**Deployment.** Pull requests get a Vercel preview, and merges to `main` deploy to production, in both cases only after the `ci` workflow passes in GitHub Actions. The ingestion worker runs separately on Railway, built from `apps/ingest/Dockerfile` (Playwright browsers included), and redeploys only when its own code or the shared packages change. Setup, environment variables, rollback and verification for both: [`docs/deploy.md`](docs/deploy.md).

**Authentication learning (SFT-41).** Local Auth.js demonstration, session revocation design,
password hashing, and protected-route exercise: [`docs/auth-learning.md`](docs/auth-learning.md).

**Sprint 3 accounts.** Local registration, sessions, role guards, branch review order, and a disposable browser preview: [`docs/sprint3-accounts.md`](docs/sprint3-accounts.md).

## Repository layout

**Internationalisation.** How to add a translated string and format amounts, percentages and dates: [`docs/i18n.md`](docs/i18n.md).

```
apps/
  web/        Public web app (Next.js) — catalogue, comparison, accounts, admin
  ingest/     Ingestion worker — crawl, extract, diff, schedule (Railway; Dockerfile here)
packages/
  db/         Prisma schema, migrations and seed — shared by web and ingest
  schema/     Shared domain types and validation, defined once
.railway/     Railway settings for the worker service (Infrastructure as Code)
```

**The web app never crawls. The worker never serves a page.** They share the database and the `packages/*` code, nothing else. The worker is a separate long-running service because a bank crawl takes minutes and serverless request timeouts would kill it mid-run. Run it locally with `pnpm build`, then `DATABASE_URL=… pnpm --filter @sift/ingest start`; `pnpm --filter @sift/ingest browser:check` checks that headless Chromium launches (after `pnpm --filter @sift/ingest exec playwright install chromium` on your machine).

A package depends on another with `"@sift/schema": "workspace:*"` in its `package.json`.

## How we work

**Branches.** Never commit to `main` — it only changes through pull requests (see [Branch protection](#branch-protection)). Name branches after the Linear issue:

```
sft-7-nextjs-tailwind
sft-6-postgres-prisma
```

**Pull requests.** Put the Linear ID in the title (`SFT-7: Configure Next.js with TypeScript and Tailwind`) so Linear links the PR to the issue. Merge once CI is green; no approving review is required. The PR template carries the Definition of Done — tick it honestly.

**AI-drafted PRs.** A pull request drafted by an AI agent is a draft for the lane owner, nothing more. The lane owner must read and understand every line and modify it as needed. Academic integrity requires this.

**Secrets.** Database URLs, AI keys and email keys go in `.env` (git-ignored) and in the hosting platform's environment settings. Never commit them. When a package needs a new variable, add it with a dummy value to that package's `.env.example`.

**Bilingual and RTL from day one.** Every user-facing string exists in Arabic and English. Use logical CSS properties (`ps-`, `pe-`, `ms-`, `me-`, `start-`, `end-`) — never `left` / `right` — and check every screen in Arabic at phone width before opening a pull request. What mirrors, the bidi traps with numbers and mixed text, and how to check a screen: [`docs/rtl.md`](docs/rtl.md). Accessibility (keyboard, screen readers, contrast) and how it is checked: [`docs/accessibility.md`](docs/accessibility.md).

## Lanes and contracts

Each member owns a **lane** — a vertical slice of the product, from database to screen (see [Team](#team)).

- Shared contracts live in two places: `packages/schema` (Zod schemas and the types derived from them) and `packages/db` (the Prisma schema and typed data-access functions). Lanes build on these instead of inventing their own shapes.
- A change to a shared contract is its own small pull request, announced to every lane it touches. Don't bury a contract change inside a feature PR.
- Seed data and `apps/ingest/fixtures` let each lane work against realistic data without waiting for another lane to finish.

## Branch protection

The repository is private on a free GitHub plan, so GitHub does **not** enforce protection or required checks on `main`. Until the repo is made public or the plan is upgraded, the team rule stands in for it: **never push to `main`; merge only through a pull request with green CI.**

## Definition of Done

A backlog item is Done only when **all** of these hold:

1. Every acceptance criterion is demonstrated, not asserted.
2. CI is green — build, lint and tests all pass.
3. It is merged to `main` through a pull request and automatically deployed to the **public URL**.
4. Both locales render, and the Arabic view has been checked in RTL at phone width.
5. Any protected route re-checks authorisation **on the server**, not only in the UI.
6. No new console errors or unhandled promise rejections.
7. This README or the schema notes are updated if setup or data shape changed.

## Team

| Member                 | Role                      | Lane                                              |
| ---------------------- | ------------------------- | ------------------------------------------------- |
| Abdullah Alammar       | Product Owner · Developer | A — Platform, data & release                      |
| Ammar                  | Developer                 | B — Visitor catalogue, comparison & notifications |
| Faisal Alrusayni (RSN) | Developer                 | C — Accounts, roles & administration              |
| Faisal TWJ             | Developer                 | D — Find & narrow + AI extraction                 |
| Nofal Almubarak        | Developer                 | E — Crawl, discovery & change detection           |

The Scrum Master rotates every Sprint, so each member holds it twice.
