/**
 * `pnpm --filter @sift/ingest browser:check` (or `node dist/browser-check.js` in the image).
 *
 * Launches headless Chromium, renders a data: URL and prints its title. Exit code 0 means the
 * browser binaries are present and work; Playwright does not download anything at launch, so a
 * pass also proves nothing had to be downloaded.
 */
import { checkBrowser } from "./browser.js";
import { createLogger, errorFields } from "./log.js";

const log = createLogger({ service: "ingest", command: "browser:check" });

try {
  const result = await checkBrowser();
  log.info(`Browser check passed: page title "${result.title}"`, {
    event: "browser.check.ok",
    ...result,
  });
} catch (error) {
  log.error("Browser check failed", { event: "browser.check.failed", ...errorFields(error) });
  process.exitCode = 1;
}
