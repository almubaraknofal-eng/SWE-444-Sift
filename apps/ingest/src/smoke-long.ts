/**
 * `pnpm --filter @sift/ingest smoke:long -- --minutes 10` (or `node dist/smoke-long.js --minutes 10`).
 *
 * Runs the long smoke job on its own: a heartbeat every 30 s, exit 0 when the time is up.
 * Ctrl+C / SIGTERM stops it early with exit code 1. Needs no database and no browser.
 */
import { parseArgs } from "node:util";
import { createLogger } from "./log.js";
import { runSmoke } from "./smoke.js";

const log = createLogger({ service: "ingest", command: "smoke:long" });

// pnpm forwards a literal "--" before the script's own arguments; drop it.
const { values } = parseArgs({
  args: process.argv.slice(2).filter((arg) => arg !== "--"),
  options: {
    minutes: { type: "string", default: "10" },
    "heartbeat-seconds": { type: "string", default: "30" },
  },
});

const minutes = Number(values.minutes);
const heartbeatSeconds = Number(values["heartbeat-seconds"]);
if (!(minutes > 0) || !(heartbeatSeconds > 0)) {
  log.error("--minutes and --heartbeat-seconds must be positive numbers", { values });
  process.exit(2);
}

const controller = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => controller.abort());
}

const result = await runSmoke({
  durationMs: minutes * 60_000,
  heartbeatMs: heartbeatSeconds * 1000,
  signal: controller.signal,
  log,
});
process.exitCode = result === "completed" ? 0 : 1;
