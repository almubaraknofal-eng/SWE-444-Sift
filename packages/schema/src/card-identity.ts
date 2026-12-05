/** Keep the meaningful query and its order, including for robots.txt matching. */
export function canonicalCardUrl(url: URL): string {
  const canonical = new URL(url);
  canonical.hash = "";
  for (const key of [...canonical.searchParams.keys()]) {
    if (/^(utm_|gclid$|fbclid$|msclkid$)/i.test(key)) canonical.searchParams.delete(key);
  }
  return canonical.href;
}

/** Exact comparison after folding spelling presentation. Keep punctuation and product words. */
export function normaliseCardName(name: string): string {
  return name.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
}
