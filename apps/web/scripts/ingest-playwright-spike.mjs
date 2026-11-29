/**
 * SFT-55: Local-only headless browser learning spike.
 * Run: pnpm --filter @sift/web exec node scripts/ingest-playwright-spike.mjs
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const fixtures = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../ingest/fixtures/synthetic",
);
const files = {
  static: "static.html",
  rendered: "client-rendered.html",
  "never-idle": "never-idle.html",
};
const server = createServer(async (request, response) => {
  if (request.url === "/ping") {
    response.writeHead(204).end();
    return;
  }
  const filename = files[request.url?.replace(/^\//, "") ?? ""];
  if (!filename) {
    response.writeHead(404).end("Not found");
    return;
  }
  try {
    const html = await readFile(resolve(fixtures, filename), "utf8");
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html);
  } catch {
    response.writeHead(500).end("Fixture unavailable");
  }
});

let browser;
try {
  await new Promise((ok, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", ok);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No local port");
  const root = "http://127.0.0.1:" + address.port;
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  await context.route("**/*", (route) =>
    route
      .request()
      .url()
      .startsWith(root + "/")
      ? route.continue()
      : route.abort("blockedbyclient"),
  );
  const requested = process.argv.find((arg) => arg.startsWith("--mode="))?.slice(7) ?? "all";
  if (requested !== "all" && !Object.hasOwn(files, requested)) throw new Error("Unknown mode");
  for (const mode of requested === "all" ? Object.keys(files) : [requested]) {
    const page = await context.newPage();
    try {
      await page.goto(root + "/" + mode, { waitUntil: "domcontentloaded", timeout: 3000 });
      const originalHtml = await readFile(resolve(fixtures, files[mode]), "utf8");
      if (mode === "rendered") await page.locator("[data-card]").waitFor({ timeout: 3000 });
      if (mode === "never-idle") {
        try {
          await page.waitForLoadState("networkidle", { timeout: 1000 });
          console.log("Network unexpectedly became idle");
        } catch {
          console.log("networkidle timed out; continuing with available DOM");
        }
      }
      // Ignore script bodies: JavaScript can contain HTML-looking text before rendering.
      const staticMarkup = originalHtml.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "");
      const hadCardBefore = /<article\b[^>]*data-card="true"/i.test(staticMarkup);
      const hasCardAfter = (await page.locator('[data-card="true"]').count()) > 0;
      console.log(JSON.stringify({ mode, hadCardBefore, hasCardAfter }));
      if (mode === "rendered" && (hadCardBefore || !hasCardAfter)) {
        throw new Error("Client-rendering demonstration did not pass");
      }
      if (mode === "static" && !hadCardBefore) {
        throw new Error("Static content should be visible without JavaScript");
      }
    } finally {
      await page.close();
    }
  }
} finally {
  if (browser) await browser.close();
  await new Promise((ok) => server.close(ok));
}
