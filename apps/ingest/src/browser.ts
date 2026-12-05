/**
 * Headless Chromium for the worker (SFT-53).
 *
 * In the deployed image the browsers come from the base image (mcr.microsoft.com/playwright, which
 * sets PLAYWRIGHT_BROWSERS_PATH=/ms-playwright). Playwright never downloads a browser when it
 * launches: a missing binary is an error, which is exactly what `checkBrowser` is there to catch.
 * The `playwright` version in package.json must equal the image tag, or Playwright looks for a
 * browser build the image does not have.
 */
import { chromium, type Browser } from "playwright";

export function launchBrowser(timeoutMs = 30_000): Promise<Browser> {
  return chromium.launch({
    headless: true,
    timeout: timeoutMs,
    // Containers get a 64 MB /dev/shm by default, too small for Chromium; use /tmp instead.
    args: ["--disable-dev-shm-usage"],
  });
}

export interface BrowserCheckResult {
  title: string;
  browserVersion: string;
  browsersPath: string | null;
  launchMs: number;
  totalMs: number;
}

export const CHECK_TITLE = "Sift browser check";

/** Launches Chromium, renders a data: URL (no network), and reads back its title. */
export async function checkBrowser(timeoutMs = 30_000): Promise<BrowserCheckResult> {
  const started = Date.now();
  const browser = await launchBrowser(timeoutMs);
  const launchMs = Date.now() - started;
  try {
    const page = await browser.newPage();
    const html = `<!doctype html><title>${CHECK_TITLE}</title><p>rendered by headless Chromium</p>`;
    await page.goto(`data:text/html,${encodeURIComponent(html)}`, { timeout: timeoutMs });
    const title = await page.title();
    if (title !== CHECK_TITLE) throw new Error(`Unexpected page title: ${JSON.stringify(title)}`);
    return {
      title,
      browserVersion: browser.version(),
      browsersPath: process.env.PLAYWRIGHT_BROWSERS_PATH ?? null,
      launchMs,
      totalMs: Date.now() - started,
    };
  } finally {
    await browser.close();
  }
}
