import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { createMemoryLogger } from "./log.js";
import { installShutdown } from "./shutdown.js";

function setup(onShutdown: () => Promise<number>, hardTimeoutMs = 1000) {
  const source = new EventEmitter();
  const exits: number[] = [];
  let exited!: (code: number) => void;
  const firstExit = new Promise<number>((resolve) => (exited = resolve));
  const log = createMemoryLogger();
  const uninstall = installShutdown({
    log,
    onShutdown,
    hardTimeoutMs,
    source,
    unrefHardTimer: false,
    exit: (code) => {
      exits.push(code);
      exited(code);
    },
  });
  return { source, exits, firstExit, log, uninstall };
}

test("SIGTERM runs the cleanup once and exits with its code", async () => {
  let calls = 0;
  const { source, exits, firstExit, uninstall } = setup(async () => {
    calls += 1;
    return 0;
  });
  source.emit("SIGTERM", "SIGTERM");
  assert.equal(await firstExit, 0);
  assert.equal(calls, 1);
  assert.deepEqual(exits, [0]);
  uninstall();
});

test("SIGINT is handled the same way", async () => {
  const { source, firstExit, uninstall } = setup(async () => 0);
  source.emit("SIGINT", "SIGINT");
  assert.equal(await firstExit, 0);
  uninstall();
});

test("a second signal during cleanup exits immediately with 1", async () => {
  let finishCleanup!: () => void;
  const { source, exits, firstExit, log, uninstall } = setup(
    () => new Promise<number>((resolve) => (finishCleanup = () => resolve(0))),
  );
  source.emit("SIGTERM", "SIGTERM");
  source.emit("SIGTERM", "SIGTERM");
  assert.equal(await firstExit, 1);
  assert.ok(log.lines.some((l) => l.event === "shutdown.forced"));

  // The cleanup finishing later must not exit a second time.
  finishCleanup();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(exits, [1]);
  uninstall();
});

test("cleanup that hangs past the hard timeout exits with 1", async () => {
  const { source, firstExit, log, uninstall } = setup(() => new Promise<number>(() => {}), 30);
  source.emit("SIGTERM", "SIGTERM");
  assert.equal(await firstExit, 1);
  assert.ok(log.lines.some((l) => l.event === "shutdown.timeout"));
  uninstall();
});

test("cleanup that throws exits with 1", async () => {
  const { source, firstExit, uninstall } = setup(async () => {
    throw new Error("disconnect failed");
  });
  source.emit("SIGTERM", "SIGTERM");
  assert.equal(await firstExit, 1);
  uninstall();
});
