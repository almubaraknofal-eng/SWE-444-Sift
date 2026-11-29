/**
 * Bounded, tolerant sitemap reading (sitemaps.org 0.9). The XML is never handed to an XML parser:
 * no DTD or external entity is ever resolved, and truncated or malformed files yield whatever
 * complete entries they contain instead of throwing.
 */

/** sitemaps.org caps a sitemap at 50,000 URLs; one bank never needs more than this. */
export const MAX_SITEMAP_ENTRIES = 5000;

export type SitemapKind = "urlset" | "sitemapindex" | null;

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decodeXml(text: string): string {
  return text.replace(
    /&(?:(amp|lt|gt|quot|apos)|#(\d+)|#x([0-9a-f]+));/gi,
    (original, named, dec, hex) => {
      if (typeof named === "string") return ENTITIES[named.toLowerCase()] ?? original;
      const code = typeof dec === "string" ? Number(dec) : parseInt(String(hex), 16);
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : original;
    },
  );
}

/** Comments, processing instructions and the DOCTYPE carry no entries; drop them first. */
function stripNoise(xml: string): string {
  return xml
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(/<\?[\s\S]*?(?:\?>|$)/g, "")
    .replace(/<!DOCTYPE[^[>]*(?:\[[\s\S]*?\])?\s*>/gi, "");
}

/** Which kind of sitemap file this is, judged by its root element (namespace prefixes allowed). */
export function sitemapKind(xml: string): SitemapKind {
  const root = /<((?:[\w.-]+:)?)(urlset|sitemapindex)\b/i.exec(stripNoise(xml));
  return root ? (root[2]?.toLowerCase() as SitemapKind) : null;
}

function locations(xml: string, entry: "url" | "sitemap"): string[] {
  const body = stripNoise(xml);
  const found: string[] = [];
  const entries = new RegExp(
    "<(?:[\\w.-]+:)?" + entry + "\\b[^>]*>([\\s\\S]*?)</(?:[\\w.-]+:)?" + entry + "\\s*>",
    "gi",
  );
  for (const match of body.matchAll(entries)) {
    if (found.length >= MAX_SITEMAP_ENTRIES) break;
    const loc = /<(?:[\w.-]+:)?loc\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?loc\s*>/i.exec(match[1] ?? "");
    if (!loc) continue;
    const raw = (loc[1] ?? "").trim();
    const cdata = /^<!\[CDATA\[([\s\S]*?)\]\]>$/.exec(raw);
    const value = cdata ? (cdata[1] ?? "").trim() : decodeXml(raw);
    if (value) found.push(value);
  }
  return found;
}

/** Page URLs from a `<urlset>` sitemap; [] for anything else. */
export function sitemapLocations(xml: string): string[] {
  return sitemapKind(xml) === "urlset" ? locations(xml, "url") : [];
}

/** Child sitemap URLs from a `<sitemapindex>`; [] for anything else. */
export function sitemapIndexLocations(xml: string): string[] {
  return sitemapKind(xml) === "sitemapindex" ? locations(xml, "sitemap") : [];
}
