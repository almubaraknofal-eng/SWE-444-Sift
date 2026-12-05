import { gunzipSync } from "node:zlib";
import { canonicalCardUrl } from "@sift/schema";
import { needsRendering, type PageRenderer, type RenderDecision } from "./render.js";
import { parseRobots, robotsAllows, type RobotsPolicy } from "./robots.js";
import { sitemapIndexLocations, sitemapKind } from "./sitemap.js";

export const CRAWLER_USER_AGENT =
  "SiftResearchBot/0.1 (+https://github.com/sweabdullah/SWE-444-Sift)";
export const MIN_HOST_DELAY_MS = 2000;
export const MAX_PAGE_DEPTH = 3;
export const MAX_PAGES_PER_RUN = 200;
/** A request that fails or times out is retried at most this many times (3 attempts in all). */
export const MAX_RETRIES = 2;
/** First retry waits this long; each further retry doubles it (2 s, then 4 s). */
export const RETRY_BASE_DELAY_MS = 2000;
export const DEFAULT_TIMEOUT_MS = 10000;
const MAX_RESPONSE_BYTES = 1000000;
/** A gzipped sitemap may expand to this much text. */
const MAX_DECOMPRESSED_BYTES = 10000000;
const MAX_REDIRECTS = 5;
/** Sitemap files fetched per run, counting the files a sitemap index points to. */
export const MAX_SITEMAP_FILES = 10;

export type CrawlEvent = {
  type:
    | "robots"
    | "fetched"
    | "excluded"
    | "error"
    | "cap"
    | "retry"
    | "redirect"
    | "rendered"
    | "render_timeout";
  url: string;
  detail: string;
  /** Follow-up fetches deliberately use depth zero. */
  limit?: "depth" | "pages" | "sitemaps";
  /** A link was seen in HTML, rather than a requested page being excluded. */
  linked?: true;
};
export interface CrawledPage {
  url: string;
  depth: number;
  html: string;
  links: Array<{ url: string; text: string }>;
  /**
   * Set when the page was rendered in the headless browser (SFT-51): `html` and `links` are then
   * from the rendered DOM. `settled: false` means the render timeout elapsed first and `html` is
   * whatever had rendered by then.
   */
  rendered?: { settled: boolean; durationMs: number; reason: string };
}
export interface CrawlResult {
  status: "completed" | "robots_unavailable";
  pages: CrawledPage[];
  sitemaps: Array<{ url: string; xml: string }>;
  events: CrawlEvent[];
  robots: RobotsPolicy | null;
  pageCapHit: boolean;
  depthCapHit: boolean;
}
export type HttpReply = {
  status: number;
  headers: Pick<Headers, "get">;
  text(): Promise<string>;
  /** Preferred when present (the real fetch has it): lets a gzip file be decompressed. */
  arrayBuffer?(): Promise<ArrayBuffer>;
};
export type Fetcher = (
  url: string,
  init: { headers: Record<string, string>; redirect: "manual"; signal: AbortSignal },
) => Promise<HttpReply>;
export interface CrawlOptions {
  entryUrls: string[];
  fetcher?: Fetcher;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
  maxPages?: number;
  maxDepth?: number;
  /** Per attempt, covering the response headers and the body. */
  timeoutMs?: number;
  /** Shared per-host spacing. Defaults to one pacer for the whole process. */
  pacer?: HostPacer;
  /** Called with each event as it happens (the same events end up in `CrawlResult.events`). */
  onEvent?: (event: CrawlEvent) => void;
  /**
   * Renders pages whose static HTML is an empty shell (SFT-51). Without one, every page takes the
   * static path. The caller owns it and closes it after the crawl.
   */
  renderer?: PageRenderer;
  /** Which pages go to the renderer. Defaults to `needsRendering`. */
  shouldRender?: (html: string) => RenderDecision;
  /** Aborted on worker shutdown: the crawl stops before its next request. */
  signal?: AbortSignal;
}

const wait = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

/**
 * Spaces the start of every request to one host by at least `minDelayMs`, across every crawl
 * that shares the pacer. Callers queue per host, so two concurrent runs against the same bank
 * still take turns instead of each keeping its own clock.
 */
export class HostPacer {
  private readonly nextStart = new Map<string, number>();
  private readonly turns = new Map<string, Promise<void>>();

  constructor(readonly minDelayMs = MIN_HOST_DELAY_MS) {}

  /** Resolves when a request to `host` may start, and books the slot after it. */
  async wait(
    host: string,
    now: () => number = Date.now,
    sleep: (milliseconds: number) => Promise<void> = wait,
  ): Promise<void> {
    const previous = this.turns.get(host) ?? Promise.resolve();
    let release = () => {};
    const mine = new Promise<void>((resolve) => {
      release = resolve;
    });
    const queue = previous.then(() => mine);
    this.turns.set(host, queue);
    await previous;
    try {
      const delay = Math.max(0, (this.nextStart.get(host) ?? -Infinity) - now());
      if (delay > 0) await sleep(delay);
      this.nextStart.set(host, now() + this.minDelayMs);
    } finally {
      release();
      if (this.turns.get(host) === queue) this.turns.delete(host);
    }
  }
}

/** The process-wide pacer used when a crawl is not given its own. */
export const sharedHostPacer = new HostPacer();

class TimeoutError extends Error {
  constructor(milliseconds: number) {
    super("Timed out after " + milliseconds + " ms");
    this.name = "TimeoutError";
  }
}
/** Not worth retrying: the same request would fail the same way. */
class PermanentError extends Error {}

const isTransient = (status: number) => status === 408 || status === 429 || status >= 500;

type Attempt = { status: number; location: string | null; body: string };

/**
 * The body as text. A gzip body (a `sitemap.xml.gz` file, served as bytes rather than with
 * Content-Encoding) is decompressed, up to MAX_DECOMPRESSED_BYTES.
 */
async function readBody(response: HttpReply): Promise<string> {
  if (!response.arrayBuffer) {
    const text = await response.text();
    if (Buffer.byteLength(text) > MAX_RESPONSE_BYTES) {
      throw new PermanentError("Response size cap exceeded");
    }
    return text;
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > MAX_RESPONSE_BYTES) throw new PermanentError("Response size cap exceeded");
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes.toString("utf8");
  try {
    return gunzipSync(bytes, { maxOutputLength: MAX_DECOMPRESSED_BYTES }).toString("utf8");
  } catch (error) {
    throw new PermanentError("Unreadable gzip body: " + String(error));
  }
}

/** The loser of a timeout race may reject later; that must not become an unhandled rejection. */
function quiet<T>(promise: Promise<T>): Promise<T> {
  promise.catch(() => undefined);
  return promise;
}

/**
 * Canonicalize candidates, never provenance; remove tracking but preserve meaningful queries.
 * Query order is kept as published: reordering would change which robots.txt rules match the
 * URL actually requested (e.g. "Disallow: /search?q=").
 */
export function canonicalUrl(raw: string, base?: string): string | null {
  try {
    const url = new URL(raw, base);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      (url.port && url.port !== "443")
    )
      return null;
    if (!url.hostname || /^(localhost|.*\.localhost)$/.test(url.hostname)) return null;
    if (/^(?:\d+\.){3}\d+$/.test(url.hostname) || url.hostname.includes(":")) return null;
    if (/javascript:/i.test(url.pathname)) return null;
    return canonicalCardUrl(url);
  } catch {
    return null;
  }
}

function decodeEntities(text: string): string {
  return text.replace(
    /&(?:amp|lt|gt|quot|apos|nbsp|#(\d+)|#x([0-9a-f]+));/gi,
    (original, decimal: string | undefined, hex: string | undefined) => {
      const basic: Record<string, string> = {
        "&amp;": "&",
        "&lt;": "<",
        "&gt;": ">",
        "&quot;": '"',
        "&apos;": "'",
        "&nbsp;": " ",
      };
      if (basic[original.toLowerCase()]) return basic[original.toLowerCase()] ?? original;
      const code = decimal ? Number(decimal) : parseInt(hex ?? "", 16);
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : original;
    },
  );
}

/** Extract links without executing remote scripts. This is not a full HTML parser. */
export function extractLinks(html: string, base: string): Array<{ url: string; text: string }> {
  const links: Array<{ url: string; text: string }> = [];
  const seen = new Set<string>();
  for (const match of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(match[1] ?? "");
    const raw = decodeEntities(href?.[1] ?? href?.[2] ?? href?.[3] ?? "");
    const url = canonicalUrl(raw, base);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    links.push({
      url,
      text: decodeEntities((match[2] ?? "").replace(/<[^>]*>/g, " "))
        .replace(/\s+/g, " ")
        .trim(),
    });
  }
  return links;
}

/**
 * Crawl one approved HTTPS hostname, returning inspectable pages/events.
 * No production worker wiring or database writes; callers own persistence.
 * Live bank requests require separate authorization and review.
 *
 * Caps: `maxPages` counts page fetch attempts (successful or not), so a run never makes more than
 * that many page requests plus robots.txt, sitemaps, redirects and retries. Depth 0 is an entry
 * URL; pages at `maxDepth` are fetched but their links are not followed. Hitting either cap ends
 * the run normally (`status: "completed"`) with `pageCapHit` / `depthCapHit` set and a "cap" event.
 */
export async function crawlBank(options: CrawlOptions): Promise<CrawlResult> {
  if (!options.entryUrls.length) throw new Error("Registered HTTPS entry URL required");
  const seeds = options.entryUrls.map((url) => canonicalUrl(url));
  if (seeds.some((url) => !url)) throw new Error("Invalid or unsafe registered URL");
  const hostname = new URL(seeds[0] ?? "").hostname;
  if (seeds.some((url) => new URL(url ?? "").hostname !== hostname)) {
    throw new Error("Crawl one approved hostname at a time");
  }
  const maxPages = Math.min(Math.max(options.maxPages ?? MAX_PAGES_PER_RUN, 1), MAX_PAGES_PER_RUN);
  const maxDepth = Math.min(Math.max(options.maxDepth ?? MAX_PAGE_DEPTH, 0), MAX_PAGE_DEPTH);
  const fetcher = options.fetcher ?? ((url, init) => fetch(url, init));
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? wait;
  const pacer = options.pacer ?? sharedHostPacer;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const shouldRender = options.shouldRender ?? needsRendering;
  const events: CrawlEvent[] = [];
  const pages: CrawledPage[] = [];
  const sitemaps: CrawlResult["sitemaps"] = [];
  const result: CrawlResult = {
    status: "completed",
    pages,
    sitemaps,
    events,
    robots: null,
    pageCapHit: false,
    depthCapHit: false,
  };
  const log = (
    type: CrawlEvent["type"],
    url: string,
    detail: string,
    context?: Pick<CrawlEvent, "limit" | "linked">,
  ) => {
    const event: CrawlEvent = { type, url, detail, ...context };
    events.push(event);
    options.onEvent?.(event);
  };
  const inScope = (raw: string) => {
    const url = canonicalUrl(raw);
    return !!url && new URL(url).hostname === hostname;
  };

  /**
   * One attempt: wait for the host's turn, then fetch. The timeout covers the headers and the
   * body, and is enforced here even if the fetcher ignores the abort signal.
   */
  async function attemptOnce(target: string): Promise<Attempt> {
    options.signal?.throwIfAborted();
    await pacer.wait(hostname, now, sleep);
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const error = new TimeoutError(timeoutMs);
        controller.abort(error);
        reject(error);
      }, timeoutMs);
    });
    try {
      const response = await Promise.race([
        quiet(
          fetcher(target, {
            redirect: "manual",
            headers: {
              "User-Agent": CRAWLER_USER_AGENT,
              Accept: "text/html,application/xml,text/xml;q=0.9,*/*;q=0.5",
            },
            signal: controller.signal,
          }),
        ),
        expired,
      ]);
      const status = response.status;
      const location = response.headers.get("location");
      // A redirect or a transient failure is not read; its body is never used.
      if ((status >= 300 && status < 400) || isTransient(status)) {
        return { status, location, body: "" };
      }
      const length = Number(response.headers.get("content-length"));
      if (Number.isFinite(length) && length > MAX_RESPONSE_BYTES) {
        throw new PermanentError("Response size cap exceeded");
      }
      const body = await Promise.race([quiet(readBody(response)), expired]);
      return { status, location, body };
    } finally {
      clearTimeout(timer);
    }
  }

  /** Up to MAX_RETRIES + 1 attempts with exponential backoff; null once recorded as an error. */
  async function attemptWithRetries(target: string): Promise<Attempt | null> {
    for (let attempt = 1; ; attempt++) {
      const backoff = RETRY_BASE_DELAY_MS * 2 ** (attempt - 1);
      const retryNote = "; retry " + attempt + "/" + MAX_RETRIES + " in " + backoff + " ms";
      let response: Attempt;
      try {
        response = await attemptOnce(target);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        if (options.signal?.aborted) throw error;
        if (error instanceof PermanentError) {
          log("error", target, reason);
          return null;
        }
        if (attempt > MAX_RETRIES) {
          log("error", target, "Failed after " + attempt + " attempts: " + reason);
          return null;
        }
        log("retry", target, reason + retryNote);
        await sleep(backoff);
        continue;
      }
      // After the last retry a transient status is returned and recorded by the caller.
      if (!isTransient(response.status) || attempt > MAX_RETRIES) return response;
      log("retry", target, "HTTP " + response.status + retryNote);
      await sleep(backoff);
    }
  }

  async function request(
    initial: string,
    policy: RobotsPolicy | null,
  ): Promise<{ url: string; status: number; body: string } | null> {
    let target = initial;
    const redirectSeen = new Set<string>();
    for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount++) {
      if (!inScope(target)) {
        log("excluded", target, "Out-of-scope or unsafe URL");
        return null;
      }
      if (policy && !robotsAllows(policy, target)) {
        log("excluded", target, "robots.txt disallowed");
        return null;
      }
      if (redirectSeen.has(target)) {
        log("error", target, "Redirect loop");
        return null;
      }
      redirectSeen.add(target);
      const response = await attemptWithRetries(target);
      if (!response) return null;
      if (response.status >= 300 && response.status < 400) {
        if (!response.location) {
          log("error", target, "Redirect lacks Location");
          return null;
        }
        const next = canonicalUrl(response.location, target);
        if (!next || !inScope(next)) {
          log("excluded", target, "Redirect leaves approved HTTPS host");
          return null;
        }
        log("redirect", target, "Redirect to " + next);
        target = next;
        continue;
      }
      return { url: target, status: response.status, body: response.body };
    }
    log("error", target, "Too many redirects");
    return null;
  }

  const robotsUrl = "https://" + hostname + "/robots.txt";
  const robotsReply = await request(robotsUrl, null);
  if (!robotsReply || ![200, 404, 410].includes(robotsReply.status)) {
    result.status = "robots_unavailable";
    log("error", robotsUrl, "robots.txt unavailable: fail closed");
    return result;
  }
  const policy =
    robotsReply.status === 200 ? parseRobots(robotsReply.body) : { rules: [], sitemaps: [] };
  result.robots = policy;
  log("robots", robotsUrl, robotsReply.status === 200 ? "Policy loaded" : "No policy published");
  // Sitemaps: those robots.txt lists, then /sitemap.xml. A sitemap index is expanded into its
  // child sitemaps (same host and robots rules), up to MAX_SITEMAP_FILES files in all.
  const defaultSitemap = "https://" + hostname + "/sitemap.xml";
  const sitemapQueue = [
    ...policy.sitemaps.map((url) => ({ url, optional: false })),
    { url: defaultSitemap, optional: true },
  ];
  const sitemapSeen = new Set<string>();
  for (const { url: listed, optional } of sitemapQueue) {
    const sitemapUrl = canonicalUrl(listed);
    if (!sitemapUrl || !inScope(sitemapUrl)) {
      log("excluded", listed, "Sitemap outside the approved HTTPS host");
      continue;
    }
    if (sitemapSeen.has(sitemapUrl)) continue;
    if (sitemapSeen.size >= MAX_SITEMAP_FILES) {
      log("cap", sitemapUrl, "Maximum " + MAX_SITEMAP_FILES + " sitemap files reached", {
        limit: "sitemaps",
      });
      break;
    }
    sitemapSeen.add(sitemapUrl);
    const response = await request(sitemapUrl, policy);
    if (!response) continue;
    if (response.status !== 200) {
      if (!optional || ![404, 410].includes(response.status))
        log("error", response.url, "Sitemap HTTP " + response.status);
      continue;
    }
    const kind = sitemapKind(response.body);
    if (!kind) {
      log("error", response.url, "Unusable sitemap: no <urlset> or <sitemapindex> root");
      continue;
    }
    sitemaps.push({ url: response.url, xml: response.body });
    if (kind === "sitemapindex")
      sitemapQueue.push(
        ...sitemapIndexLocations(response.body).map((url) => ({ url, optional: false })),
      );
  }

  const queue = seeds
    .filter((url): url is string => url !== null)
    .map((url) => ({ url, depth: 0 }));
  const queued = new Set(seeds as string[]);
  const visited = new Set<string>();
  let attempts = 0;
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const item = queue[cursor];
    if (!item) break;
    if (visited.has(item.url)) continue;
    if (attempts >= maxPages) {
      result.pageCapHit = true;
      log("cap", item.url, "Maximum " + maxPages + " pages reached", { limit: "pages" });
      break;
    }
    visited.add(item.url);
    if (!robotsAllows(policy, item.url)) {
      log("excluded", item.url, "robots.txt disallowed");
      continue;
    }
    attempts++;
    const reply = await request(item.url, policy);
    if (!reply) continue;
    if (visited.has(reply.url) && reply.url !== item.url) continue;
    visited.add(reply.url);
    if (reply.status !== 200) {
      log("error", reply.url, "HTTP " + reply.status);
      continue;
    }
    const page: CrawledPage = { url: reply.url, html: reply.body, depth: item.depth, links: [] };
    const decision = options.renderer ? shouldRender(reply.body) : null;
    if (options.renderer && decision?.render) {
      await renderInto(page, options.renderer, decision, policy);
    }
    page.links = extractLinks(page.html, page.url);
    const links = page.links;
    pages.push(page);
    log("fetched", reply.url, "depth=" + item.depth);
    for (const link of links) {
      if (!inScope(link.url) || queued.has(link.url) || visited.has(link.url)) continue;
      queued.add(link.url);
      if (!robotsAllows(policy, link.url)) {
        log("excluded", link.url, "robots.txt disallowed", { linked: true });
        continue;
      }
      if (item.depth >= maxDepth) {
        // A followable link one level too deep: the depth cap, not the site, ended this branch.
        if (!result.depthCapHit) {
          result.depthCapHit = true;
          log("cap", link.url, "Maximum link depth " + maxDepth + " reached", { limit: "depth" });
        }
        continue;
      }
      queue.push({ url: link.url, depth: item.depth + 1 });
    }
  }
  return result;

  /**
   * Replace a shell page's static HTML with its rendered DOM. Every request the browser makes (the
   * page load, its scripts and API calls) goes through the same gate as a static fetch: it must
   * stay on the approved host, be allowed by robots.txt, and wait for the host's turn. Anything
   * else is blocked and counted. Links in the rendered page are still filtered by scope and
   * robots.txt before they are followed. If the browser fails, the static HTML is kept.
   */
  async function renderInto(
    page: CrawledPage,
    renderer: PageRenderer,
    decision: RenderDecision,
    policy: RobotsPolicy,
  ): Promise<void> {
    options.signal?.throwIfAborted();
    let blocked = 0;
    const gate = async (raw: string): Promise<boolean> => {
      const target = canonicalUrl(raw);
      if (!target || !inScope(target) || !robotsAllows(policy, target)) {
        blocked++;
        return false;
      }
      if (options.signal?.aborted) return false;
      await pacer.wait(hostname, now, sleep);
      return true;
    };
    const blockedNote = () =>
      blocked ? `; blocked ${blocked} off-host or disallowed request(s)` : "";
    try {
      const rendered = await renderer.render(page.url, { signal: options.signal, gate });
      const finalUrl = canonicalUrl(rendered.url);
      if (finalUrl && finalUrl !== page.url && !inScope(finalUrl)) {
        log("excluded", page.url, "Rendered page navigated off the approved HTTPS host");
        return;
      }
      page.html = rendered.html;
      page.rendered = {
        settled: rendered.settled,
        durationMs: rendered.durationMs,
        reason: decision.reason,
      };
      if (rendered.settled) {
        log(
          "rendered",
          page.url,
          `Rendered (${decision.reason}) in ${rendered.durationMs} ms${blockedNote()}`,
        );
      } else {
        log(
          "render_timeout",
          page.url,
          `Render timed out after ${rendered.durationMs} ms; captured the DOM rendered so far` +
            blockedNote(),
        );
      }
    } catch (error) {
      if (options.signal?.aborted) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      log("error", page.url, "Render failed, kept static HTML: " + reason);
    }
  }
}
