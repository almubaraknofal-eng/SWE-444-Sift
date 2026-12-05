import { defineConfig } from "vitest/config";

// @sift/schema unit tests (SFT-76). Extraction, normalisation and diff tests run on stored
// fixtures in test/fixtures/extractions; the setup file makes any network call fail the test.
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    setupFiles: ["test/no-network.ts"],
  },
});
