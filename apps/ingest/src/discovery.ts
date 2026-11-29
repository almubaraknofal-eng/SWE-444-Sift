import { canonicalUrl, type CrawlResult } from "./polite-crawler.js";
import { robotsAllows } from "./robots.js";

export type DiscoveryStage = "sitemap" | "heuristic" | "ai";
export type DiscoveryDecision = "candidate" | "rejected" | "pending";
export interface DiscoveryRecord {
  url: string;
  stage: DiscoveryStage;
  decision: DiscoveryDecision;
  reason: string;
  confidence?: number;
}
export interface Classification {
  isCardPage: boolean;
  reason: string;
  confidence: number;
}
export type CardPageClassifier = (input: {
  url: string;
  linkText: string;
  html?: string;
}) => Promise<Classification>;
export interface DiscoveryResult {
  candidates: DiscoveryRecord[];
  /** Full decision trail for administrator review; discovery never publishes cards. */
  decisions: DiscoveryRecord[];
  classifierPending: boolean;
}

function decodeXml(text: string): string {
  const entities: Record<string, string> = {
    "&amp;": "&",
    "&lt;": "<",
    "&gt;": ">",
    "&quot;": '"',
    "&apos;": "'",
  };
  return text.replace(/&(?:amp|lt|gt|quot|apos);/g, (match) => entities[match] ?? match);
}

/** Bounded extraction from already fetched/saved XML; external entities are never resolved. */
export function sitemapLocations(xml: string): string[] {
  if (!/<(?:\w+:)?urlset\b/i.test(xml)) return [];
  const locations: string[] = [];
  const entries = xml.matchAll(/<(?:\w+:)?url\b[^>]*>([\s\S]*?)<\/(?:\w+:)?url>/gi);
  for (const entry of entries) {
    if (locations.length >= 5000) break;
    const match = /<(?:\w+:)?loc\b[^>]*>([\s\S]*?)<\/(?:\w+:)?loc>/i.exec(entry[1] ?? "");
    if (match) locations.push(decodeXml((match[1] ?? "").trim()));
  }
  return locations;
}

const CARD_URL = /(?:credit[-_/]?cards?|cards?\/|بطاق(?:ات|ة)|visa[-_/]|mastercard[-_/])/i;
const CARD_TEXT =
  /(?:credit\s*card|visa\s+(?:gold|platinum|infinite|signature)|mastercard|بطاق(?:ات|ة)\s*(?:ائتمان|الائتمان|فيزا|ماستركارد)?)/i;
const NON_CARD = /(?:\/login|\/account|\/contact|\/privacy|\/terms|\/faq|\/careers|\/about)/i;

function looksLikeCardPage(url: string): boolean {
  const path = new URL(url).pathname;
  return CARD_URL.test(path) && !NON_CARD.test(path);
}

/**
 * Three-stage decision cascade: sitemap first, link/URL heuristics second,
 * injected AI classifier last. No AI provider or credential is hardcoded.
 * Missing AI produces an explicit pending decision instead of a false positive.
 */
export async function discoverCardPages(
  crawl: CrawlResult,
  options: { hostname: string; classifier?: CardPageClassifier },
): Promise<DiscoveryResult> {
  const decisions: DiscoveryRecord[] = [];
  const seen = new Set<string>();
  const permitted = (raw: string) => {
    const url = canonicalUrl(raw);
    if (
      !url ||
      new URL(url).hostname !== options.hostname ||
      !crawl.robots ||
      !robotsAllows(crawl.robots, url)
    ) {
      return null;
    }
    return url;
  };
  const record = (item: DiscoveryRecord) => {
    seen.add(item.url);
    decisions.push(item);
  };

  // Stage 1: prefer the approved site's already-fetched sitemap URLs.
  for (const sitemap of crawl.sitemaps) {
    for (const raw of sitemapLocations(sitemap.xml)) {
      const url = permitted(raw);
      if (!url || seen.has(url)) continue;
      if (looksLikeCardPage(url)) {
        record({
          url,
          stage: "sitemap",
          decision: "candidate",
          reason: "Card-like URL listed in " + sitemap.url,
        });
      }
    }
  }

  // Stage 2: fallback/link enrichment using both text and URL patterns.
  const links = new Map<string, string>();
  for (const page of crawl.pages) {
    for (const link of page.links) {
      const url = permitted(link.url);
      if (url && !seen.has(url)) {
        links.set(url, ((links.get(url) ?? "") + " " + link.text).trim());
      }
    }
  }
  for (const [url, linkText] of links) {
    if (seen.has(url) || NON_CARD.test(new URL(url).pathname)) continue;
    const byUrl = looksLikeCardPage(url);
    const byText = CARD_TEXT.test(linkText);
    if (byUrl || byText) {
      record({
        url,
        stage: "heuristic",
        decision: "candidate",
        reason: byUrl ? "Card-related URL pattern" : "Card-related link text",
      });
      continue;
    }

    // Stage 3: ambiguous links use the swappable AI interface (SFT-61).
    if (!options.classifier) {
      record({
        url,
        stage: "ai",
        decision: "pending",
        reason: "Ambiguous: AI provider not configured",
      });
      continue;
    }
    try {
      const classified = await options.classifier({
        url,
        linkText,
        html: crawl.pages.find((page) => page.url === url)?.html,
      });
      record({
        url,
        stage: "ai",
        decision: classified.isCardPage ? "candidate" : "rejected",
        confidence: classified.confidence,
        reason: classified.reason,
      });
    } catch (error) {
      record({
        url,
        stage: "ai",
        decision: "pending",
        reason: "AI classifier error: " + String(error),
      });
    }
  }

  return {
    candidates: decisions.filter((item) => item.decision === "candidate"),
    decisions,
    classifierPending: decisions.some((item) => item.stage === "ai" && item.decision === "pending"),
  };
}
