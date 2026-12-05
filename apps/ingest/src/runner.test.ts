import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryLogger } from "./log.js";
import { createJobRunner, type JobContext } from "./runner.js";

/** A job that stays running until the test releases it. */
function controllableJob() {
  let release!: () => void;
  let seen: JobContext | undefined;
  const calls: string[] = [];
  const job = async (context: JobContext) => {
    seen = context;
    calls.push(context.reason);
    await new Promise<void>((resolve) => {
      release = resolve;
      context.signal.addEventListener("abort", () => resolve(), { once: true });
    });
  };
  return { job, calls, release: () => release(), context: () => seen };
}

test("a tick while a run is going is skipped, not queued", async () => {
  const log = createMemoryLogger();
  const { job, calls, release } = controllableJob();
  const runner = createJobRunner(job, log);

  const first = runner.tick("schedule");
  assert.equal(runner.isRunning, true);
  assert.equal(await runner.tick("schedule"), "skipped_overlap");
  assert.equal(await runner.tick("schedule"), "skipped_overlap");

  release();
  assert.equal(await first, "completed");
  assert.deepEqual(calls, ["schedule"], "the skipped ticks never ran the job");
  assert.equal(log.lines.filter((l) => l.overlap === true).length, 2);

  // Once the run has finished, the next tick runs again.
  const second = runner.tick("schedule");
  release();
  assert.equal(await second, "completed");
  assert.deepEqual(calls, ["schedule", "schedule"]);
});

test("a failing run is logged and does not block the next tick", async () => {
  const log = createMemoryLogger();
  let attempts = 0;
  const runner = createJobRunner(async () => {
    attempts += 1;
    if (attempts === 1) throw new Error("database unreachable");
  }, log);

  assert.equal(await runner.tick("schedule"), "failed");
  const failed = log.lines.find((l) => l.event === "run.failed");
  assert.ok(failed);
  assert.deepEqual((failed.error as { message: string }).message, "database unreachable");
  assert.equal(await runner.tick("schedule"), "completed");
});

test("a per-tick job overrides the default job", async () => {
  const ran: string[] = [];
  const runner = createJobRunner(async () => void ran.push("default"), createMemoryLogger());
  await runner.tick("startup-smoke", async () => void ran.push("smoke"));
  await runner.tick("schedule");
  assert.deepEqual(ran, ["smoke", "default"]);
});

test("stop() with nothing running returns idle and refuses later ticks", async () => {
  let ran = false;
  const runner = createJobRunner(async () => void (ran = true), createMemoryLogger());
  assert.equal(await runner.stop(1000), "idle");
  assert.equal(runner.isStopping, true);
  assert.equal(await runner.tick("schedule"), "skipped_stopping");
  assert.equal(ran, false);
});

test("stop() aborts the running job's signal and waits for it to finish", async () => {
  const { job, context } = controllableJob();
  const runner = createJobRunner(job, createMemoryLogger());
  const run = runner.tick("schedule");

  const stopped = await runner.stop(1000);
  assert.equal(stopped, "finished");
  assert.equal(context()?.signal.aborted, true);
  assert.equal(await run, "completed");
  assert.equal(runner.isRunning, false);
});

test("stop() gives up after the grace period if the job ignores the signal", async () => {
  let release!: () => void;
  const runner = createJobRunner(
    () => new Promise<void>((resolve) => (release = resolve)),
    createMemoryLogger(),
  );
  const run = runner.tick("schedule");

  const started = Date.now();
  assert.equal(await runner.stop(50), "timed_out");
  assert.ok(Date.now() - started < 1000);

  release();
  await run;
});
