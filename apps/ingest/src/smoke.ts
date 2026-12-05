/**
 * A long, do-nothing job that stands in for a slow crawl (SFT-52: "a crawl that takes ten minutes
 * completes when it runs on the worker"). It logs a heartbeat every `heartbeatMs` and returns once
 * `durationMs` has passed, or early if `signal` is aborted.
 */
import { setTimeout as sleep } from "node:timers/promises";
import type { Logger } from "./log.js";

export interface SmokeOptions {
  durationMs: number;
  heartbeatMs?: number;
  signal?: AbortSignal;
  log: Logger;
}

export async function runSmoke(options: SmokeOptions): Promise<"completed" | "aborted"> {
  const { durationMs, heartbeatMs = 30_000, signal, log } = options;
  const started = Date.now();
  log.info("Smoke job started", { event: "smoke.started", durationMs, heartbeatMs });
  let beats = 0;
  for (;;) {
    const elapsed = Date.now() - started;
    if (elapsed >= durationMs) break;
    try {
      await sleep(Math.min(heartbeatMs, durationMs - elapsed), undefined, { signal });
    } catch {
      log.warn("Smoke job aborted", { event: "smoke.aborted", elapsedMs: Date.now() - started });
      return "aborted";
    }
    beats += 1;
    const now = Date.now() - started;
    log.info("Smoke job heartbeat", {
      event: "smoke.heartbeat",
      beat: beats,
      elapsedS: Math.round(now / 1000),
      remainingS: Math.max(0, Math.round((durationMs - now) / 1000)),
    });
  }
  log.info("Smoke job completed", {
    event: "smoke.completed",
    elapsedMs: Date.now() - started,
    heartbeats: beats,
  });
  return "completed";
}
