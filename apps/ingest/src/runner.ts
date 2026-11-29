/**
 * Runs one job at a time. The scheduler calls `tick()`; this module decides whether a run starts.
 *
 * - Overlap guard: a tick that arrives while a run is still going is skipped, not queued. A bank
 *   crawl can take longer than the tick interval, and queued ticks would pile up behind it.
 * - Shutdown: `stop()` refuses new ticks, asks the running job to finish through its AbortSignal,
 *   and waits up to a grace period for it to settle.
 */
import { errorFields, type Logger } from "./log.js";

export interface JobContext {
  /** Aborted when the worker is shutting down. Long jobs check it between units of work. */
  signal: AbortSignal;
  /** What started this run, for the logs. */
  reason: string;
  log: Logger;
}

export type Job = (context: JobContext) => Promise<void>;

export type TickResult = "completed" | "failed" | "skipped_overlap" | "skipped_stopping";
export type StopResult = "idle" | "finished" | "timed_out";

export interface JobRunner {
  /**
   * Starts a run unless one is already going or the runner is stopping. Resolves when it ends.
   * `job` overrides the default job for this one run (the startup smoke job uses it).
   */
  tick(reason: string, job?: Job): Promise<TickResult>;
  /** Stops accepting ticks, aborts the running job, and waits up to `graceMs` for it to end. */
  stop(graceMs: number): Promise<StopResult>;
  readonly isRunning: boolean;
  readonly isStopping: boolean;
}

export function createJobRunner(
  defaultJob: Job,
  log: Logger,
  now: () => number = Date.now,
): JobRunner {
  let current: Promise<TickResult> | null = null;
  let controller: AbortController | null = null;
  let stopping = false;
  let runCount = 0;

  async function execute(job: Job, reason: string, signal: AbortSignal): Promise<TickResult> {
    const runId = ++runCount;
    const runLog = log.child({ runId, trigger: reason });
    const startedAt = now();
    runLog.info("Job run started", { event: "run.started" });
    try {
      await job({ signal, reason, log: runLog });
      runLog.info("Job run completed", {
        event: "run.completed",
        durationMs: now() - startedAt,
        aborted: signal.aborted,
      });
      return "completed";
    } catch (error) {
      // A failed run is logged and the worker keeps going: the next tick tries again.
      runLog.error("Job run failed", {
        event: "run.failed",
        durationMs: now() - startedAt,
        ...errorFields(error),
      });
      return "failed";
    }
  }

  return {
    get isRunning() {
      return current !== null;
    },
    get isStopping() {
      return stopping;
    },

    tick(reason, job = defaultJob) {
      if (stopping) {
        log.info("Tick skipped: worker is shutting down", {
          event: "tick.skipped",
          trigger: reason,
        });
        return Promise.resolve("skipped_stopping");
      }
      if (current) {
        log.warn("Tick skipped: the previous run is still going", {
          event: "tick.skipped",
          trigger: reason,
          overlap: true,
        });
        return Promise.resolve("skipped_overlap");
      }
      controller = new AbortController();
      const run = execute(job, reason, controller.signal).finally(() => {
        current = null;
        controller = null;
      });
      current = run;
      return run;
    },

    async stop(graceMs) {
      stopping = true;
      const running = current;
      if (!running) return "idle";
      log.info("Asking the running job to stop", { event: "stop.waiting", graceMs });
      controller?.abort(new Error("Worker is shutting down"));
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<"timed_out">((resolve) => {
        timer = setTimeout(() => resolve("timed_out"), graceMs);
      });
      const result = await Promise.race([running.then(() => "finished" as const), timeout]);
      clearTimeout(timer);
      return result;
    },
  };
}
