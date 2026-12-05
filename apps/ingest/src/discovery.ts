import { canonicalUrl, type CrawlResult } from "./polite-crawler.js";
import { robotsAllows } from "./robots.js";
import { sitemapLocations } from "./sitemap.js";

/** Which stage found (or, for "ai", decided) a URL. Stored as the discovery_stage enum. */
export type DiscoveryStage = "sitemap" | "heuristic" | "ai";
/** Stored as the discovery_decision enum. */
export type DiscoveryDecision = "candidate" | "rejected" | "pending";

/** One URL discovery considered, and why it decided what it did. One per URL per run. */
export interface DiscoveryRecord {
  url: string;
  stage: DiscoveryStage;
  decision: DiscoveryDecision;
  reason: string;
  /** 0–1, set by the classifier for "ai" records. */
  confidence?: number;
  /** The classifier's id, for "ai" records. */
  classifier?: string;
  /** Where the URL was seen: the sitemap file or the page that linked to it. */
  foundOn: string;
  /** The link text it was seen with, when it came from a page. */
  linkText?: string;
}

export interface ClassifierInput {
  url: string;
  /** Every text the crawl saw this URL linked with, joined. Empty for a sitemap-only URL. */
  linkText: string;
  /** The page itself, when the crawl fetched it. */
  html?: string;
}
export type ClassifierVerdict = "card" | "not_card" | "unsure";
export interface Classification {
  verdict: ClassifierVerdict;
  /** 0–1. */
  confidence: number;
  reason: string;
}

/**
 * The AI classification stage. Any implementation can be swapped in: the provider-backed one
 * arrives with SFT-61. "unsure" (or a failure) leaves the URL pending for an administrator
 * instead of guessing.
 */
export interface CardPageClassifier {
  /** Recorded with every decision, e.g. "deterministic-stub-v1" or "<provider>:<model>". */
  readonly id: string;
  classify(input: ClassifierInput): Promise<Classification>;
}

export interface DiscoveryResult {
  /** Accepted candidates, in the order found. */
  candidates: DiscoveryRecord[];
  /** Every URL considered: candidates, rejections and pending. Persist with the crawl run. */
  decisions: DiscoveryRecord[];
  /** True when at least one sitemap yielded a URL on the bank's host that robots.txt allows. */
  sitemapUsable: boolean;
  /** Links with no card signal at all: not recorded one by one, only counted. */
  linksWithoutSignal: number;
  classifierPending: boolean;
  /** First in-scope sitemap card signal excluded by robots.txt, if any. */
  blockedSitemapCandidate?: string;
}

/** Most AI classifications per run; the rest stay pending. Bounds cost once SFT-61 lands. */
export const MAX_AI_CLASSIFICATIONS = 50;

// Strong signals: a URL or link text that names credit cards. Arabic matches the decoded path.
const CARD_URL =
  /(?:credit[-_ ]?cards?|(?:^|[/_-])cards?(?:[/_.-]|$)|بطاق(?:ات|ة)(?:[-_ ]?(?:ال)?ائتمان)?)/i;
const CARD_TEXT =
  /(?:credit\s*cards?|\bcards?$|^cards?\b|(?:visa|mastercard|amex)\s+(?:gold|platinum|infinite|signature|titanium|world)|بطاق(?:ات|ة)\s*(?:ائتمان|الائتمان|ائتمانية|فيزا|ماستركارد)?)/i;
// A card, but not a credit card: never accepted on a pattern alone; the classifier decides.
const NOT_CREDIT = /(?:debit|prepaid|mada|gift[-_ ]?card|مدى|مسبقة\s*الدفع|خصم)/i;
// Weak signals: worth asking the classifier about, not enough to accept.
const WEAK =
  /(?:offer|reward|cash[-_ ]?back|points|miles|premium|platinum|signature|infinite|titanium|visa|mastercard|amex|عروض|عرض|مكافآ?ت|نقاط|أميال|بلاتيني|ذهبية)/i;
// Never card pages.
const NON_CARD =
  /(?:\/login|\/logon|\/sign-?in|\/account|\/contact|\/privacy|\/terms|\/faq|\/careers|\/about|\/branches|\/atm)/i;

/** The path with Arabic (and other escaped) characters decoded, so the patterns can see them. */
function readablePath(url: string): string {
  const path = new URL(url).pathname;
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

type Signal = "strong" | "weak" | "none" | "excluded";

function signal(url: string, linkText: string): { signal: Signal; reason: string } {
  const path = readablePath(url);
  if (NON_CARD.test(path)) return { signal: "excluded", reason: "Account or site page" };
  const byUrl = CARD_URL.test(path);
  const byText = CARD_TEXT.test(linkText);
  if ((byUrl || byText) && (NOT_CREDIT.test(path) || NOT_CREDIT.test(linkText))) {
    return { signal: "weak", reason: "Card page that may be debit or prepaid" };
  }
  if (byUrl) return { signal: "strong", reason: "Card-related URL pattern" };
  if (byText) return { signal: "strong", reason: "Card-related link text" };
  if (WEAK.test(path) || WEAK.test(linkText)) {
    return { signal: "weak", reason: "Possible card wording in URL or link text" };
  }
  return { signal: "none", reason: "No card signal" };
}

const CONTENT_EVIDENCE: readonly RegExp[] = [
  /annual\s+fee/i,
  /credit\s+limit/i,
  /minimum\s+(?:monthly\s+)?(?:salary|income)/i,
  /cash\s*back/i,
  /(?:visa|mastercard|american express)/i,
  /credit\s+card/i,
  /الرسوم\s+السنوية|رسوم\s+سنوية/,
  /الحد\s+الائتماني/,
  /بطاقة\s+ائتمان/,
  /الحد\s+الأدنى\s+للراتب/,
];

/**
 * The default classifier until SFT-61 picks a provider. Deterministic: it reads only the fetched
 * page, counting credit-card terms (annual fee, credit limit, minimum salary...). Without the
 * page it is "unsure", so the URL stays pending rather than being guessed.
 */
export const deterministicCardPageClassifier: CardPageClassifier = {
  id: "deterministic-stub-v1",
  async classify({ html }) {
    if (!html) return { verdict: "unsure", confidence: 0, reason: "Page not fetched" };
    const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/gi, " ");
    const hits = CONTENT_EVIDENCE.filter((term) => term.test(text)).length;
    if (hits >= 3) {
      return { verdict: "card", confidence: 0.6, reason: hits + " credit-card terms on the page" };
    }
    if (hits === 0) {
      return { verdict: "not_card", confidence: 0.6, reason: "No credit-card terms on the page" };
    }
    return { verdict: "unsure", confidence: 0.3, reason: "Only " + hits + " credit-card term(s)" };
  },
};

function validClassification(value: unknown): value is Classification {
  if (!value || typeof value !== "object") return false;
  const { verdict, confidence, reason } = value as Record<string, unknown>;
  return (
    (verdict === "card" || verdict === "not_card" || verdict === "unsure") &&
    typeof confidence === "number" &&
    confidence >= 0 &&
    confidence <= 1 &&
    typeof reason === "string"
  );
}

/**
 * Three-stage decision cascade: sitemap first, link/URL heuristics second, the classifier last.
 * - Sitemap: URLs listed in the bank's sitemaps with a card URL become candidates.
 * - Heuristic: links from crawled pages (not already in a sitemap) with a card URL or link text.
 * - AI: every URL with only a weak signal, from either source, goes to `classifier`, which
 *   accepts, rejects, or leaves it pending. URLs with no signal at all are only counted.
 * Only URLs on `hostname` that robots.txt allows are considered. Discovery never publishes.
 */
export async function discoverCardPages(
  crawl: CrawlResult,
  options: { hostname: string; classifier?: CardPageClassifier; maxClassifications?: number },
): Promise<DiscoveryResult> {
  const classifier = options.classifier ?? deterministicCardPageClassifier;
  const budget = options.maxClassifications ?? MAX_AI_CLASSIFICATIONS;
  const decisions: DiscoveryRecord[] = [];
  const seen = new Set<string>();
  const ambiguous: Array<{ url: string; linkText: string; foundOn: string; why: string }> = [];
  let sitemapUsable = false;
  let blockedSitemapCandidate: string | undefined;
  let linksWithoutSignal = 0;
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

  // Stage 1: the bank's own sitemaps.
  for (const sitemap of crawl.sitemaps) {
    for (const raw of sitemapLocations(sitemap.xml)) {
      const url = permitted(raw);
      if (!url) {
        const blocked = canonicalUrl(raw);
        if (
          !blockedSitemapCandidate &&
          blocked &&
          crawl.robots &&
          new URL(blocked).hostname === options.hostname &&
          !robotsAllows(crawl.robots, blocked) &&
          ["strong", "weak"].includes(signal(blocked, "").signal)
        )
          blockedSitemapCandidate = blocked;
        continue;
      }
      sitemapUsable = true;
      if (seen.has(url)) continue;
      const found = signal(url, "");
      if (found.signal === "strong") {
        seen.add(url);
        decisions.push({
          url,
          stage: "sitemap",
          decision: "candidate",
          reason: found.reason + " in the sitemap",
          foundOn: sitemap.url,
        });
      } else if (found.signal === "weak") {
        seen.add(url);
        ambiguous.push({ url, linkText: "", foundOn: sitemap.url, why: found.reason });
      }
    }
  }

  // Stage 2: links on the crawled pages, by URL pattern and link text.
  const links = new Map<string, { text: string; foundOn: string }>();
  for (const page of crawl.pages) {
    for (const link of page.links) {
      const url = permitted(link.url);
      if (!url) continue;
      const known = links.get(url);
      if (known) known.text = (known.text + " " + link.text).trim();
      else links.set(url, { text: link.text, foundOn: page.url });
    }
  }
  for (const [url, link] of links) {
    if (seen.has(url)) {
      // Already queued for the classifier from the sitemap: give it the link text too.
      const pending = ambiguous.find((item) => item.url === url);
      if (pending && !pending.linkText) pending.linkText = link.text;
      continue;
    }
    seen.add(url);
    const found = signal(url, link.text);
    if (found.signal === "strong") {
      decisions.push({
        url,
        stage: "heuristic",
        decision: "candidate",
        reason: found.reason,
        foundOn: link.foundOn,
        linkText: link.text,
      });
    } else if (found.signal === "weak") {
      ambiguous.push({ url, linkText: link.text, foundOn: link.foundOn, why: found.reason });
    } else {
      linksWithoutSignal++;
    }
  }

  // Stage 3: the classifier decides each remaining ambiguous URL.
  let used = 0;
  for (const item of ambiguous) {
    const base = {
      url: item.url,
      stage: "ai" as const,
      classifier: classifier.id,
      foundOn: item.foundOn,
      ...(item.linkText ? { linkText: item.linkText } : {}),
    };
    if (used >= budget) {
      decisions.push({ ...base, decision: "pending", reason: "Classification budget reached" });
      continue;
    }
    used++;
    try {
      const result: unknown = await classifier.classify({
        url: item.url,
        linkText: item.linkText,
        html: crawl.pages.find((page) => page.url === item.url)?.html,
      });
      if (!validClassification(result)) throw new Error("Malformed classification");
      decisions.push({
        ...base,
        decision:
          result.verdict === "card"
            ? "candidate"
            : result.verdict === "not_card"
              ? "rejected"
              : "pending",
        confidence: result.confidence,
        reason: result.reason,
      });
    } catch (error) {
      decisions.push({
        ...base,
        decision: "pending",
        reason: "Classifier error: " + (error instanceof Error ? error.message : String(error)),
      });
    }
  }

  return {
    candidates: decisions.filter((item) => item.decision === "candidate"),
    decisions,
    sitemapUsable,
    linksWithoutSignal,
    classifierPending: decisions.some((item) => item.stage === "ai" && item.decision === "pending"),
    ...(blockedSitemapCandidate ? { blockedSitemapCandidate } : {}),
  };
}
