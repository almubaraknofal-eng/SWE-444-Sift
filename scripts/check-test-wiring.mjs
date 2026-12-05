#!/usr/bin/env node
/**
 * SFT-76: a test file in any package must run in CI. `pnpm test` runs each workspace package's
 * own `test` script, so a package that has test files but no `test` script would be skipped in
 * silence. This check runs first and fails instead.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const SKIP = new Set(["node_modules", "dist", ".next", ".turbo", "coverage"]);
const TEST_FILE = /\.(test|spec)\.(ts|tsx|mts|js|mjs)$/;

function hasTests(dir) {
  for (const entry of readdirSync(dir)) {
    if (SKIP.has(entry) || entry.startsWith(".")) continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory() ? hasTests(path) : TEST_FILE.test(entry)) return true;
  }
  return false;
}

const problems = [];
for (const group of ["apps", "packages"]) {
  for (const name of readdirSync(join(root, group))) {
    const dir = join(root, group, name);
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    } catch {
      continue;
    }
    if (hasTests(dir) && !manifest.scripts?.test) {
      problems.push(`${group}/${name} (${manifest.name}) has test files but no "test" script`);
    }
  }
}

if (problems.length) {
  console.error("Tests that CI would never run:\n  " + problems.join("\n  "));
  process.exit(1);
}
console.log("Every package with test files has a test script.");
