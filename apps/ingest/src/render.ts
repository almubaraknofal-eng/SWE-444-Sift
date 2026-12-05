/**
 * Rendering JavaScript-heavy pages in headless Chromium (SFT-51, S-42).
 *
 * Most pages are read from their static HTML, which is cheap. A page only goes to the browser
 * when its static HTML looks like an empty shell that scripts fill in later (`needsRendering`).
 * The renderer then loads the page, waits for it to settle (network idle), and serialises the
 * live DOM. A page that never settles is not lost: when the render timeout elapses, whatever has
 * rendered so far is captured and the result says it timed out, so the caller can record it.
 *
 * The browser comes from the worker image (SFT-53, browser.ts). It never downloads a browser.
 */
import type { Browser, BrowserContext, Page } from "playwright";
import { launchBrowser } from "./browser.js";

// ─── Deciding whether a page needs a browser ────────────────────────────────

/** Below this much visible text, a page that runs scripts is treated as a shell. */
export const MIN_STATIC_TEXT_CHARS = 400;

/** Placeholder text a client-rendered page shows before its scripts run (English and Arabic). */
const LOADING_TEXT =
  /\b(loading|please wait)\b|(?:enable|turn on) javascript|javascript (?:is )?(?:required|disabled)|جار(?:ي|ٍ)? التحميل|يرجى الانتظار|(?:يرجى|الرجاء) تفعيل (?:الجافا ?سكربت|javascript)/i;

/** A common single-page-app mount point left empty in the static HTML. */
const EMPTY_APP_MOUNT =
  /<(div|main|section)\b[^>]*\bid\s*=\s*["'](?:root|app|__next|__nuxt|main-app|app-root)["'][^>]*>\s*<\/\1\s*>|<app-root\b[^>]*>\s*<\/app-root\s*>/i;

export interface RenderDecision {
  render: boolean;
  reason: string;
}

/** The text a visitor would read, without scripts, styles, templates or markup. */
export function visibleText(html: string): string {
  return html
    .replace(/<(script|style|noscript|template|svg)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Decide from the static HTML alone whether the page has to be rendered. A page without any
 * script cannot change after it loads, so it always takes the static path.
 */
export function needsRendering(html: string): RenderDecision {
  if (!/<script\b/i.test(html))
    return { render: false, reason: "no scripts: static HTML is final" };
  if (EMPTY_APP_MOUNT.test(html)) return { render: true, reason: "empty app mount point" };
  // The placeholder is looked for in what a visitor sees before scripts run, plus <noscript>.
  const noscript = [...html.matchAll(/<noscript\b[^>]*>([\s\S]*?)<\/noscript\s*>/gi)]
    .map((m) => m[1] ?? "")
    .join(" ");
  const text = visibleText(html);
  if (LOADING_TEXT.test(text) || LOADING_TEXT.test(noscript)) {
    return { render: true, reason: "loading or enable-JavaScript placeholder" };
  }
  if (text.length < MIN_STATIC_TEXT_CHARS) {
    return { render: true, reason: `only ${text.length} characters of visible text` };
  }
  return { render: false, reason: `static HTML has ${text.length} characters of visible text` };
}

// ─── The renderer ───────────────────────────────────────────────────────────

export interface RenderResult {
  /** The URL the browser ended on (after any client-side redirect). */
  url: string;
  /** The live DOM, serialised after scripts ran. */
  html: string;
  /** False when the render timeout elapsed before the page settled. */
  settled: boolean;
  durationMs: number;
}

/**
 * Decides, for every request the browser is about to make (the page itself, its scripts, its API
 * calls), whether it may go out, and waits for the host's turn before saying yes. The crawler
 * supplies it, so the browser obeys the same host check, robots.txt and per-host spacing as
 * the static fetches.
 */
export type RequestGate = (url: string) => Promise<boolean>;

export interface RenderOptions {
  signal?: AbortSignal;
  gate?: RequestGate;
}

export interface PageRenderer {
  readonly id: string;
  render(url: string, options?: RenderOptions): Promise<RenderResult>;
  /** Closes the browser, if one was launched. Safe to call more than once. */
  close(): Promise<void>;
}

export interface PlaywrightRendererOptions {
  /** Total time for one page, from navigation to capture. */
  timeoutMs?: number;
  /** Sent with the page and every request it makes. */
  userAgent: string;
  /** Injected in tests; defaults to the worker's headless Chromium. */
  launch?: () => Promise<Browser>;
  now?: () => number;
}

/**
 * Every browser request waits for the host's 2 s turn, so a page that loads a handful of
 * same-host scripts and API calls needs several turns before it can settle.
 */
export const DEFAULT_RENDER_TIMEOUT_MS = 30_000;

/**
 * Resource types the renderer never downloads. Card figures are text in the DOM; images, fonts,
 * video and stylesheets only add load on the bank's servers.
 */
const SKIPPED_RESOURCES = new Set(["image", "media", "font", "stylesheet"]);

/**
 * One browser per renderer, launched on the first page that needs it, so a crawl whose pages are
 * all static never starts Chromium. Each page gets a fresh context (no shared cookies or storage).
 */
export function createPlaywrightRenderer(options: PlaywrightRendererOptions): PageRenderer {
  const timeoutMs = options.timeoutMs ?? DEFAULT_RENDER_TIMEOUT_MS;
  const launch = options.launch ?? (() => launchBrowser());
  const now = options.now ?? Date.now;
  let browser: Promise<Browser> | null = null;

  async function capture(page: Page, fallbackUrl: string): Promise<{ url: string; html: string }> {
    try {
      return { url: page.url() || fallbackUrl, html: await page.content() };
    } catch {
      // A page mid-navigation can refuse content(); read the DOM directly instead.
      // A string expression: this package compiles without the DOM types.
      const html = await page
        .evaluate<string>("document.documentElement ? document.documentElement.outerHTML : ''")
        .catch(() => "");
      return { url: page.url() || fallbackUrl, html };
    }
  }

  return {
    id: "playwright-chromium",

    async render(url, { signal, gate } = {}) {
      signal?.throwIfAborted();
      browser ??= launch();
      const started = now();
      const deadline = started + timeoutMs;
      const remaining = () => Math.max(1, deadline - now());
      let context: BrowserContext | null = null;
      const onAbort = () => void context?.close().catch(() => undefined);
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        context = await (
          await browser
        ).newContext({
          userAgent: options.userAgent,
          javaScriptEnabled: true,
          serviceWorkers: "block",
        });
        await context.route("**/*", async (route) => {
          const request = route.request();
          if (SKIPPED_RESOURCES.has(request.resourceType())) return route.abort("blockedbyclient");
          if (gate && !(await gate(request.url()))) return route.abort("blockedbyclient");
          return route.continue();
        });
        const page = await context.newPage();
        let settled = true;
        try {
          await page.goto(url, { waitUntil: "domcontentloaded", timeout: remaining() });
          // "Settled" = no network requests for 500 ms. A page that polls forever never gets
          // there; the timeout below is what ends the wait.
          await page.waitForLoadState("networkidle", { timeout: remaining() });
        } catch (error) {
          signal?.throwIfAborted();
          if (!isTimeout(error)) throw error;
          settled = false;
        }
        const { url: finalUrl, html } = await capture(page, url);
        return { url: finalUrl, html, settled, durationMs: now() - started };
      } finally {
        signal?.removeEventListener("abort", onAbort);
        await context?.close().catch(() => undefined);
      }
    },

    async close() {
      const running = browser;
      browser = null;
      if (running) await (await running.catch(() => null))?.close();
    },
  };
}

function isTimeout(error: unknown): boolean {
  return (
    error instanceof Error && (error.name === "TimeoutError" || /timeout/i.test(error.message))
  );
}
