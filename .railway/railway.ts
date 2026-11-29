/**
 * Railway project for the ingestion worker (SFT-52, SFT-53), as Railway Infrastructure as Code.
 *
 * Railway reads this file only when someone runs the CLI (`railway config plan` / `apply`), never
 * during a deploy. Railway's older per-service railway.json / railway.toml ("Config as Code") is
 * deprecated, new services cannot opt into it, and it stops being read on 2027-01-01, so this
 * file is used instead. Setup and verification steps: docs/deploy.md, "Worker (Railway)".
 *
 * Only the worker lives in this Railway project. The web app is on Vercel and the database is
 * Neon, so neither is declared here. Do not add resources by hand in the dashboard: an apply
 * deletes whatever this file does not declare.
 */
import { defineRailway, github, preserve, project, service } from "railway/iac";

export default defineRailway(() => {
  const worker = service("ingest-worker", {
    // Deploy from main, and only after every GitHub Actions workflow on the commit has passed
    // ("Wait for CI").
    source: github("sweabdullah/SWE-444-Sift", { branch: "main", checkSuites: true }),
    build: {
      builder: "DOCKERFILE",
      // The build context is the repository root (no root directory), so the image can include
      // packages/db and packages/schema.
      dockerfilePath: "apps/ingest/Dockerfile",
      // Gitignore-style, matched from the repository root. A push that touches none of these
      // (for example a web-only change under apps/web/) does not redeploy the worker.
      watchPatterns: [
        "/apps/ingest/**",
        "/packages/**",
        "/package.json",
        "/pnpm-lock.yaml",
        "/pnpm-workspace.yaml",
        "/tsconfig.base.json",
        "/.dockerignore",
      ],
    },
    deploy: {
      // Exactly one worker: the overlap guard is per process.
      numReplicas: 1,
      // Restart after a crash. "ALWAYS" is not offered on Free/Trial; 10 is their maximum.
      restartPolicyType: "ON_FAILURE",
      restartPolicyMaxRetries: 10,
      // Always on. A sleeping worker would miss its schedule (it has no inbound traffic to wake it).
      sleepApplication: false,
      // On redeploy the old container gets SIGTERM, then SIGKILL this many seconds later
      // (Railway's default is 0). The worker reads RAILWAY_DEPLOYMENT_DRAINING_SECONDS and stops
      // its running job within that window.
      drainingSeconds: 60,
      // No healthcheck and no start command: the worker serves no HTTP, and the image's CMD
      // (`node dist/main.js`) is the start command.
    },
    env: {
      // The SAME database as production web (Neon, pooled URL). Set its value in the dashboard
      // as a sealed variable; preserve() keeps that value and stops this file from managing it.
      DATABASE_URL: preserve(),
      // When the worker checks which banks are due (UTC). Each bank's own crawl_cadence_days
      // decides whether it is actually crawled.
      INGEST_CRON: "0 * * * *",
    },
  });

  return project("sift", { resources: [worker] });
});
