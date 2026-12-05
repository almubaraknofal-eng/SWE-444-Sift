/**
 * Worker settings, all from environment variables (see apps/ingest/.env.example).
 * Only DATABASE_URL is required; everything else has a default that suits Railway.
 */
export interface WorkerConfig {
  /** Five-field cron expression, evaluated in UTC. When the worker checks which banks are due. */
  cron: string;
  /** Launch Chromium once at startup and exit if it fails (proves the image has its browsers). */
  browserCheckOnStart: boolean;
  /** Run one due-banks check right after startup instead of waiting for the first cron tick. */
  runOnStart: boolean;
  /** If set, run the long smoke job once at startup, for this many minutes (SFT-52 demo). */
  smokeMinutes: number | null;
  /** How long a shutdown waits for the running job before giving up, in ms. */
  shutdownGraceMs: number;
  /** Banks crawled per tick at most, so banks due together are staggered (S-48). */
  maxBanksPerTick: number;
}

export const DEFAULT_CRON = "0 * * * *";

function flag(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === "") return fallback;
  const v = value.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(v)) return true;
  if (["0", "false", "no", "off"].includes(v)) return false;
  throw new Error(`Expected a boolean, got ${JSON.stringify(value)}`);
}

function positiveNumber(name: string, value: string | undefined): number | null {
  if (value === undefined || value.trim() === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} must be a positive number`);
  return n;
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  // Railway sends SIGKILL this many seconds after SIGTERM (railway.ts sets it). Keep 5 s for
  // disconnecting from the database and flushing logs.
  const drainingS = positiveNumber(
    "RAILWAY_DEPLOYMENT_DRAINING_SECONDS",
    env.RAILWAY_DEPLOYMENT_DRAINING_SECONDS,
  );
  const graceOverride = positiveNumber("INGEST_SHUTDOWN_GRACE_MS", env.INGEST_SHUTDOWN_GRACE_MS);
  const shutdownGraceMs =
    graceOverride ?? (drainingS ? Math.max(1_000, drainingS * 1000 - 5_000) : 25_000);

  return {
    cron: env.INGEST_CRON?.trim() || DEFAULT_CRON,
    browserCheckOnStart: flag(env.INGEST_BROWSER_CHECK_ON_START, true),
    runOnStart: flag(env.INGEST_RUN_ON_START, false),
    smokeMinutes: positiveNumber("INGEST_SMOKE_MINUTES", env.INGEST_SMOKE_MINUTES),
    shutdownGraceMs,
    maxBanksPerTick:
      positiveNumber("INGEST_MAX_BANKS_PER_TICK", env.INGEST_MAX_BANKS_PER_TICK) ?? 1,
  };
}
