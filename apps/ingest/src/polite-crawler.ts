import { parseRobots, robotsAllows, type RobotsPolicy } from "./robots.js";

export const CRAWLER_USER_AGENT = "SiftResearchBot/0.1 (+https://github.com/sweabdullah/SWE-444-Sift)";
export const MIN_HOST_DELAY_MS = 2000;
export const MAX_PAGE_DEPTH = 3;
export const MAX_PAGES_PER_RUN = 200;
const MAX_RESPONSE_BYTES = 1000000;
const MAX_REDIRECTS = 5;

export type CrawlEvent = {
  type: "robots" | "fetched" | "excluded" | "error" | "cap" | "retry" | "redirect";
  url: string;
  detail: string;
};
export interface CrawledPage {
  url: string;
  depth: number;
  html: string;
  links: Array<{ url: string; text: string }>;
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
export type HttpReply = { status: number; headers: Pick<Headers, "get">; text(): Promise<string> };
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
  timeoutMs?: number;
}

const wait = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

/** Canonicalize candidates, never provenance; remove tracking but preserve meaningful queries. */
export function canonicalUrl(raw: string, base?: string): string | null {
  try {
    const url = new URL(raw, base);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      (url.port && url.port !== "443")
    ) return null;
    if (!url.hostname || /^(localhost|.*\.localhost)$/.test(url.hostname)) return null;
    if (/^(?:\d+\.){3}\d+$/.test(url.hostname) || url.hostname.includes(":")) return null;
    if (/javascript:/i.test(url.pathname)) return null;
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|gclid$|fbclid$|msclkid$)/i.test(key)) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    return url.toString();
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
  let nextStart = 0;
  const log = (type: CrawlEvent["type"], url: string, detail: string) => {
    events.push({ type, url, detail });
  };
  const inScope = (raw: string) => {
    const url = canonicalUrl(raw);
    return !!url && new URL(url).hostname === hostname;
  };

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
      let response: HttpReply | undefined;
      for (let attempt = 0; attempt <= 2; attempt++) {
        const delay = Math.max(0, nextStart - now());
        if (delay) await sleep(delay);
        nextStart = now() + MIN_HOST_DELAY_MS;
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 10000);
        try {
          response = await fetcher(target, {
            redirect: "manual",
            headers: {
              "User-Agent": CRAWLER_USER_AGENT,
              Accept: "text/html,application/xml,text/xml;q=0.9,*/*;q=0.5",
            },
            signal: controller.signal,
          });
          const transient =
            response.status === 408 || response.status === 429 || response.status >= 500;
          if (!transient || attempt === 2) break;
          log("retry", target, "HTTP " + response.status + ", attempt " + (attempt + 1) + "/2");
        } catch (error) {
          if (attempt === 2) {
            log("error", target, "Request failed after three attempts: " + String(error));
            return null;
          }
          log("retry", target, "Request failed, attempt " + (attempt + 1) + "/2");
        } finally {
          clearTimeout(timeout);
        }
        await sleep(2000 * 2 ** attempt);
      }
      if (!response) {
        log("error", target, "No response");
        return null;
      }
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (!location) {
          log("error", target, "Redirect lacks Location");
          return null;
        }
        const next = canonicalUrl(location, target);
        if (!next || !inScope(next)) {
          log("excluded", target, "Redirect leaves approved HTTPS host");
          return null;
        }
        log("redirect", target, "Redirect to " + next);
        target = next;
        continue;
      }
      const length = Number(response.headers.get("content-length"));
      if (Number.isFinite(length) && length > MAX_RESPONSE_BYTES) {
        log("error", target, "Response size cap exceeded");
        return null;
      }
      let body: string;
      try {
        body = await response.text();
      } catch (error) {
        log("error", target, "Unreadable response: " + String(error));
        return null;
      }
      if (Buffer.byteLength(body) > MAX_RESPONSE_BYTES) {
        log("error", target, "Response size cap exceeded");
        return null;
      }
      return { url: target, status: response.status, body };
    }
    log("error", target, "Too many redirects");
    return null;
  }

  const robotsUrl = "https://" + hostname + "/robots.txt";
  const robotsReply = await request(robotsUrl, null);
  if (
    !robotsReply ||
    ![200, 404, 410].includes(robotsReply.status)
  ) {
    result.status = "robots_unavailable";
    log("error", robotsUrl, "robots.txt unavailable: fail closed");
    return result;
  }
  const policy =
    robotsReply.status === 200
      ? parseRobots(robotsReply.body)
      : { rules: [], sitemaps: [] };
  result.robots = policy;
  log("robots", robotsUrl, robotsReply.status === 200 ? "Policy loaded" : "No policy published");
  const sitemapUrls = [
    ...new Set([...policy.sitemaps, "https://" + hostname + "/sitemap.xml"]),
  ]
    .filter(inScope)
    .slice(0, 5);
  for (const sitemapUrl of sitemapUrls) {
    const response = await request(sitemapUrl, policy);
    if (response?.status === 200 && /<urlset\b|<sitemapindex\b/i.test(response.body)) {
      sitemaps.push({ url: response.url, xml: response.body });
    }
  }

  const queue = seeds.filter((url): url is string => url !== null).map((url) => ({ url, depth: 0 }));
  const queued = new Set(seeds as string[]);
  const visited = new Set<string>();
  let attempts = 0;
  for (let cursor = 0; cursor < queue.length; cursor++) {
    if (attempts >= maxPages) {
      result.pageCapHit = true;
      log("cap", queue[cursor]?.url ?? "", "Maximum " + maxPages + " pages reached");
      break;
    }
    const item = queue[cursor];
    if (!item) break;
    if (visited.has(item.url)) continue;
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
    const links = extractLinks(reply.body, reply.url);
    pages.push({ url: reply.url, html: reply.body, depth: item.depth, links });
    log("fetched", reply.url, "depth=" + item.depth);
    if (item.depth >= maxDepth) {
      if (links.some((link) => inScope(link.url) && !visited.has(link.url))) {
        result.depthCapHit = true;
        log("cap", reply.url, "Maximum link depth " + maxDepth + " reached");
      }
      continue;
    }
    for (const link of links) {
      if (!inScope(link.url) || queued.has(link.url) || visited.has(link.url)) continue;
      if (!robotsAllows(policy, link.url)) {
        log("excluded", link.url, "robots.txt disallowed");
        continue;
      }
      queued.add(link.url);
      queue.push({ url: link.url, depth: item.depth + 1 });
    }
  }
  return result;
}
