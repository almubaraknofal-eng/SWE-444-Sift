# SFT-55 (K-10): Playwright headless browser automation

**Outcome.** A Developer can fetch a client-rendered page reliably and knows when a headless browser is not needed. The production renderer is SFT-51. This note is the learning spike that comes before it. Crawl rules (robots.txt, host boundary, 2 s spacing) are in [crawling-policy.md](crawling-policy.md).

## First decide: do you need a browser at all?

Check each bank before assuming it needs a browser. When a product page is server-rendered, a plain `fetch()` already returns the fees and rates in the HTML, and that is what the SFT-49 crawler does. A browser typically costs far more memory and time per page, and it makes many more requests to the bank (scripts, XHR, images, fonts).

| Signal in the plain HTTP response                                                                             | Use                                                    |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| The card names and figures are in the HTML                                                                    | `fetch()`, no browser                                  |
| The data is in an embedded JSON blob (`<script type="application/json">`, `__NEXT_DATA__`)                    | `fetch()` and parse the JSON                           |
| The body is an empty shell (`<div id="root">`, "Loading…") and the content appears only after JavaScript runs | Playwright                                             |
| A login, CAPTCHA or bot challenge appears                                                                     | **Stop.** A browser must never be used to get past it. |

## Run the demo (no bank requests)

The demo is [`apps/web/scripts/ingest-playwright-spike.mjs`](../apps/web/scripts/ingest-playwright-spike.mjs). It lives in `apps/web` only because `@sift/web` already has `@playwright/test` as a devDependency (for its auth e2e tests), so it adds no dependency. Nothing imports it, `next build` ignores it, and CI does not run it. It serves the synthetic pages in `apps/ingest/fixtures/synthetic/` on `127.0.0.1` and **aborts every other request** through `context.route()`.

```bash
pnpm install
pnpm --filter @sift/web exec playwright install chromium   # one-time browser download
pnpm --filter @sift/web exec node scripts/ingest-playwright-spike.mjs
# optional: --mode=static | --mode=rendered | --mode=never-idle
```

Expected output:

```text
{"mode":"static","hadCardBefore":true,"hasCardAfter":true,"renderedHtmlHasCard":true}
{"mode":"rendered","hadCardBefore":false,"hasCardAfter":true,"renderedHtmlHasCard":true}
networkidle timed out; continuing with available DOM
{"mode":"never-idle","hadCardBefore":true,"hasCardAfter":true,"renderedHtmlHasCard":true}
```

| Fixture                | What it teaches                                                                                                                       |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `static.html`          | The card is already in the HTTP response. A browser adds nothing, so use `fetch()`.                                                   |
| `client-rendered.html` | The card is absent from the HTTP response and inserted by JavaScript 120 ms later. Waiting for the `[data-card]` locator finds it.    |
| `never-idle.html`      | The page polls `/ping` every 120 ms, so the network is never quiet for 500 ms and `networkidle` times out. The DOM is still readable. |

The run was verified in real Chromium on GitHub Actions on 29 November 2026 ([run 46301367427](https://github.com/sweabdullah/SWE-444-Sift/actions/runs/46301367427)), before the `renderedHtmlHasCard` field was added. It was re-run locally on Windows after that change.

## The four things to know

**1. Launching.** `chromium.launch({ headless: true })` starts a browser. `browser.newContext()` gives an isolated, cookie-free session in which the user agent and request routing are set. `context.newPage()` opens a tab. Always close the page, the context and the browser in `finally`, or the process leaks Chromium instances. Each Playwright version needs its own browser build, so re-run `playwright install` after upgrading the package.

**2. Waiting: wait for the thing you need, not for the network.** The Playwright docs mark `waitUntil: "networkidle"` and `waitForLoadState("networkidle")` as **DISCOURAGED**. "Idle" means no network connections for at least 500 ms. Pages with analytics, polling or long-lived connections may never reach it. Instead:

```js
await page.goto(url, { waitUntil: "domcontentloaded", timeout: 15_000 });
await page.locator("[data-card]").first().waitFor({ timeout: 10_000 }); // the content we need
```

`domcontentloaded` returns as soon as the HTML has been parsed. The locator wait then retries until the element is **visible** (the default `state`), or throws when the timeout runs out. The Playwright docs steer you from the older `page.waitForSelector()` to `locator.waitFor()` and web-first assertions.

**3. Extracting rendered HTML.** `await page.content()` returns the serialised **live DOM**, doctype included, after scripts have run. That differs from `response.text()`, which returns the bytes the server sent. For a single element, use `locator.innerHTML()` or `locator.textContent()`.

**4. Pages that never settle.** Pass an explicit `timeout` to every `goto` and every wait, and never rely on defaults. A timeout throws a `TimeoutError` (`playwright.errors.TimeoutError`), but **the page is still open**. Catch the error, then call `page.content()` to keep whatever has rendered, and record that the page timed out. The `never-idle` fixture shows this.

```js
try {
  await page.waitForLoadState("networkidle", { timeout: 1_000 }); // shown only to demonstrate the failure
} catch (error) {
  if (!(error instanceof errors.TimeoutError)) throw error;
}
const html = await page.content(); // still works
```

## Installing browsers for a server or CI

- On CI or Linux: `npx playwright install --with-deps chromium` downloads Chromium and installs the OS libraries it needs. Headless-only jobs can add `--only-shell` to skip the full Chromium build.
- In Docker: use the official image `mcr.microsoft.com/playwright:v<version>-noble`, with `<version>` equal to the `@playwright/test` / `playwright` version in the lockfile. If the versions differ, Playwright cannot find its browsers. Run it with `--init --ipc=host`. Microsoft says the image is meant for testing and development and is "not recommended" for visiting untrusted sites. For crawling, it recommends a non-root user (`--user pwuser`) plus the seccomp profile Playwright provides.

## Rules for the SFT-51 production renderer

- Try the static fetch first. Launch Chromium only when the decision table above says to.
- Wait for a specific selector with a bounded timeout. On a timeout, keep `page.content()` and log it.
- Every request the browser makes must pass the crawler's host check and robots.txt, use the `SiftResearchBot` User-Agent (set with `browser.newContext({ userAgent })`), and respect the 2 s per-host spacing. Use `context.route()` to block other hosts and to skip images, fonts and media. **This demo blocks other hosts but does not implement robots.txt or spacing, so it must never be pointed at a bank.**
- Run one page at a time per bank, and close everything in `finally`.

**Packaging.** SFT-53 installs Playwright properly in `apps/ingest`. When that lands, move this demo next to it (for example to `apps/ingest/scripts/`) and import from `playwright` rather than `@playwright/test`. Until then, the demo deliberately adds nothing to `apps/ingest`'s dependencies.

## How SFT-51 implements it

`apps/ingest/src/render.ts`, used by `crawlBank` when a `renderer` is passed (the worker passes one once crawling is wired in, SFT-48).

- **Static first.** `needsRendering(html)` decides from the static HTML alone. A page with no `<script>` never goes to the browser. A page with scripts is rendered only if it looks like a shell: an empty app mount (`#root`, `#app`, `#__next`, `<app-root>`), a loading or "enable JavaScript" placeholder (English or Arabic, including `<noscript>`), or fewer than 400 characters of visible text.
- **Settle, with a ceiling.** The renderer waits for `domcontentloaded`, then for network idle. Default ceiling 30 s per page. On a timeout it serialises whatever the DOM holds and returns `settled: false`; the crawler records a `render_timeout` event and keeps that HTML (`page.rendered.settled === false`).
- **One gate for every browser request.** The crawler gives the renderer a gate. Each request the browser makes (the page, its scripts, its XHR/fetch calls) must stay on the approved HTTPS host and be allowed by robots.txt, and it waits for the host's 2 s turn in the shared `HostPacer`. Everything else is aborted and counted in the `rendered` event. Images, media, fonts and stylesheets are never requested.
- **Failure keeps the static page.** A crashed render records an `error` event and the static HTML stays. A page that navigates off the host is not used.
- **One browser per crawl**, launched lazily on the first shell page, a fresh context (no cookies, service workers blocked) per page, closed in `finally`.

Tests: `apps/ingest/src/render.test.ts`. The last two tests drive real Chromium against the synthetic fixtures on `127.0.0.1`. They skip themselves where Chromium is not installed (the plain CI runner); the worker image has it.

## References

- [Playwright `Page` API](https://playwright.dev/docs/api/class-page) (`goto`, `waitForLoadState`, `content`, `setDefaultTimeout`)
- [Playwright locators](https://playwright.dev/docs/locators) and [auto-waiting](https://playwright.dev/docs/actionability)
- [Playwright browsers and `install --with-deps`](https://playwright.dev/docs/browsers)
- [Playwright Docker image](https://playwright.dev/docs/docker)
