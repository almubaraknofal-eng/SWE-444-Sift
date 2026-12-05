/**
 * Graceful shutdown on SIGTERM (what Railway sends when it replaces or stops a deployment) and
 * SIGINT (Ctrl+C locally).
 *
 * The first signal runs `onShutdown` once and then exits with the code it returns. A second
 * signal, or `onShutdown` taking longer than `hardTimeoutMs`, exits at once with code 1, so the
 * process never hangs past the platform's SIGKILL.
 */
import { errorFields, type Logger } from "./log.js";

export interface SignalSource {
  on(signal: NodeJS.Signals, listener: (signal: NodeJS.Signals) => void): unknown;
  off(signal: NodeJS.Signals, listener: (signal: NodeJS.Signals) => void): unknown;
}

export interface ShutdownOptions {
  log: Logger;
  /** Does the cleanup and returns the exit code. */
  onShutdown: (signal: NodeJS.Signals) => Promise<number>;
  hardTimeoutMs: number;
  signals?: NodeJS.Signals[];
  source?: SignalSource;
  exit?: (code: number) => void;
  /**
   * Unref the hard-timeout timer so it never keeps a finished process alive (default true).
   * Tests pass false: with nothing else pending, an unref'd timer lets Node end the test early.
   */
  unrefHardTimer?: boolean;
}

/** Installs the handlers. Returns a function that removes them again (used by tests). */
export function installShutdown(options: ShutdownOptions): () => void {
  const {
    log,
    onShutdown,
    hardTimeoutMs,
    signals = ["SIGTERM", "SIGINT"],
    source = process,
    exit = (code) => process.exit(code),
    unrefHardTimer = true,
  } = options;
  let shuttingDown = false;
  let exited = false;
  const exitOnce = (code: number) => {
    if (exited) return;
    exited = true;
    exit(code);
  };

  const handler = (signal: NodeJS.Signals) => {
    if (shuttingDown) {
      log.warn("Second signal: exiting now", { event: "shutdown.forced", signal });
      exitOnce(1);
      return;
    }
    shuttingDown = true;
    log.info("Shutdown requested", { event: "shutdown.started", signal, hardTimeoutMs });
    const hardTimer = setTimeout(() => {
      log.error("Shutdown took too long: exiting now", { event: "shutdown.timeout", signal });
      exitOnce(1);
    }, hardTimeoutMs);
    if (unrefHardTimer) hardTimer.unref?.();
    onShutdown(signal)
      .then((code) => {
        log.info("Shutdown complete", { event: "shutdown.complete", signal, exitCode: code });
        exitOnce(code);
      })
      .catch((error: unknown) => {
        log.error("Shutdown failed", { event: "shutdown.failed", signal, ...errorFields(error) });
        exitOnce(1);
      })
      .finally(() => clearTimeout(hardTimer));
  };

  for (const signal of signals) source.on(signal, handler);
  return () => {
    for (const signal of signals) source.off(signal, handler);
  };
}
