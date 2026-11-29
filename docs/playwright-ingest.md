# SFT-55 (K-10) — Playwright headless browser learning

This learning spike demonstrates **when Playwright is necessary**, how to wait for selectors, how to extract rendered HTML, and why network-idle may never happen.

## Run locally (no bank requests)

The example lives in apps/web/scripts because @sift/web already has @playwright/test installed. It serves saved synthetic HTML from apps/ingest/fixtures/synthetic on localhost only and **blocks all external browser requests**.

1. From the repository root, run: pnpm install
2. Install the local test browser: pnpm --filter @sift/web exec playwright install chromium
3. Run the demo: pnpm --filter @sift/web exec node scripts/ingest-playwright-spike.mjs

Optional modes: --mode=static, --mode=rendered, --mode=never-idle.

| Fixture              | Expected observation                                                                                    |
| -------------------- | ------------------------------------------------------------------------------------------------------- |
| static.html          | The card is in the initial HTTP HTML: browser rendering is unnecessary.                                 |
| client-rendered.html | Initial HTML lacks the card. JavaScript renders a card; waiting for [data-card] finds it.               |
| never-idle.html      | Repeated network requests prevent networkidle; a timeout is logged, then the available DOM is returned. |

The script prints a JSON result for each fixture, with hadCardBefore and hasCardAfter. It closes pages, the browser, and the localhost server after the test.

## Rules for the future SFT-51 production renderer

- Try **static HTTP fetching first**. Launch headless Chromium only if important content is absent.
- Prefer a known **DOM selector** and a bounded timeout to unconditional networkidle. Recover available content even after a timeout.
- Browser requests (including images, scripts, and XHR) must obey robots.txt, per-host pacing, host restrictions, and crawl limits. **This spike does not implement those network-wide protections and must never be pointed at real banks.**
- Never bypass authentication, CAPTCHAs, WAF, bank terms, or an express block. Bound browser concurrency and capture errors.

This fulfills the SFT-55 learning objective, not SFT-51's production renderer. See the SFT-54 policy and the Linear SFT-55 issue for follow-on context.

## Verified headless-browser run

On 29 November 2026, all three fixtures passed in real Chromium on GitHub Actions:

- Static: card present before and after browser rendering.
- Client-rendered: card absent from static HTML and present after JavaScript execution.
- Never-idle: bounded network-idle wait timed out, and the available DOM remained readable.

[Browser smoke-test evidence](https://github.com/sweabdullah/SWE-444-Sift/actions/runs/46301367427).
