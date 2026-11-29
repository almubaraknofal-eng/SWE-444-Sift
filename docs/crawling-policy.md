# SFT-54 (K-9): Responsible bank-site crawling

**Scope:** Sift's educational credit-card discovery worker, **not** a general-purpose web scraper. This is the crawl policy used by [SFT-49](../apps/ingest/src/polite-crawler.ts) and page discovery in SFT-50. No live bank sites are contacted by the examples below.

## Policy at a glance

| Rule               | Sift policy                                                                                                                                    | Reason                                                         |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Crawl targets      | Start only from URLs registered for an approved bank; follow only the same HTTPS hostname                                                      | Do not accidentally visit third-party links or unrelated sites |
| Identification     | Send \`SiftResearchBot/0.1 (+https://github.com/sweabdullah/SWE-444-Sift)\` on **every** request, including robots and sitemaps                | Identify the educational crawler and its project               |
| robots.txt         | Fetch \`/robots.txt\` before pages, respect the most specific matching Allow/Disallow rule for the bot; a tie permits Allow                    | Honor publisher restrictions, as defined by RFC 9309           |
| Missing robots     | A definite 404/410 means no robots file was published; record the status and proceed conservatively                                            | Missing rules are different from inaccessible rules            |
| Unavailable robots | 401/403, 429, timeouts, 5xx, malformed/oversize responses: **stop this host** (fail closed); do not use cached permission as an excuse         | Avoid crawling when authorization or policy cannot be verified |
| Delay              | At least **2 seconds between request starts per host**, including retries, robots, sitemaps and redirects; honor longer site limits            | Avoid burdening a bank                                         |
| Limits             | Maximum link depth **3** (entry page depth 0), **200 HTML pages** per bank/run, bounded sitemap references and response sizes                  | Avoid runaway work                                             |
| Retries            | At most **2 retries** after initial timeout or transient failure; exponential backoff, then log an error and continue with other allowed pages | A bad page does not cause an endless run                       |
| Redirects          | Inspect each redirect; never follow to a different hostname, non-HTTPS URL, credentials in URL, or blocked path                                | Prevent bypassing the bank boundary                            |
| Forbidden behavior | No logins, credential use, CAPTCHAs, WAF bypass, paid endpoints, personal data, API probing, or evasion of rate limits                         | The intended scope is public product information               |

Do not launch a live crawl just because it is technically possible. The project owner should approve the exact bank hostnames, review their terms of service and any opt-out notices, and provide a reachable contact route. A robots allowance does **not** constitute legal permission; conversely, public access does not override terms, intellectual-property rights, privacy rules, or a direct request to stop. If a bank objects or serves a blocking response, stop and escalate. Respect copyright when retaining bank HTML: use minimal, sanitized excerpts and avoid exposing third-party copies publicly. This note is technical and ethical guidance, not a legal opinion.

## Robots rules: a synthetic walk-through

The file [robots.txt](../apps/ingest/fixtures/synthetic/robots.txt) has these rules:

\`\`\`text
User-agent: SiftResearchBot
Disallow: /private/
Disallow: /cards/internal/
Allow: /cards/internal/public-overview
Sitemap: https://bank.example.test/sitemap.xml

User-agent: *
Disallow: /account/
\`\`\`

For SiftResearchBot, \`/cards/gold\` is **allowed**, \`/private/customer\` is **disallowed**, \`/cards/internal/offer\` is **disallowed**, and \`/cards/internal/public-overview\` is **allowed** by its more specific exception. The matching specific bot group takes precedence over the wildcard group; do not incorrectly combine wildcard restrictions when the specific group matches. Robots rules apply to URL paths (and, where applicable, queries), not link text.

RFC 9309 uses the **longest matching rule** and favors Allow on equally specific matches. It supports the \`*\` wildcard and end anchor \`$\`. Patterns and URL comparison are based on percent-encoded paths; do not implement robots logic with a simple \`pathname.includes()\` check. Lines such as \`Crawl-delay\` are nonstandard; Sift enforces its own >=2 s minimum and follows stricter bank restrictions where known. The file's \`Sitemap:\` directives are discovery hints, not automatic fetch permission.

## Sitemaps and canonical URLs

The synthetic [sitemap.xml](../apps/ingest/fixtures/synthetic/sitemap.xml) lists:

- \`https://bank.example.test/cards/gold\` — a candidate card page;
- \`https://bank.example.test/cards/platinum\` — another candidate;
- \`https://bank.example.test/about\` — not a credit-card page.

A sitemap is a list of **hints**, not permission to bypass robots or the registered host boundary. Parse \`<urlset><url><loc>...\` entries or \`<sitemapindex><sitemap><loc>...\` references, with finite depth/count/size limits. Never use a sitemap to fetch paths disallowed by robots. Real sitemaps may be split, nested, gzip-compressed, namespaced or contain unrelated URLs. Bound each expansion and fail safely.

Canonicalise candidate URLs for matching by removing fragments, normalising hostname/scheme/default port and reducing known tracking parameters (e.g. \`utm_*\`). Preserve meaningful query parameters; do not collapse genuinely distinct card pages. Keep original source URLs for audit provenance. Reject embedded credentials, out-of-scope hosts and unsupported URL schemes. Any \`<link rel="canonical">\` hint is **untrusted** until its host and path are checked.

## When to use Playwright

First try the static HTML response. If it contains the card links and required content, **skip the browser**: static fetching is faster, cheaper and easier on the host. Use a headless browser only if a permitted page actually requires client-side rendering. If used, obey exactly the same robots, origin and rate limits for **every request** the browser initiates; do not let browser requests silently defeat the crawler policy. Never use it to get around an access restriction. A separate learning spike is documented in [playwright-ingest.md](playwright-ingest.md).

## How to explain this in a five-minute review

1. **Technical:** "Our crawler starts at bank URLs the admin registered. It checks robots, limits itself to that host, identifies itself, waits at least two seconds, stops at 200 pages or depth 3 and records timeouts rather than hammering the site."
2. **Sitemaps:** "We inspect published sitemaps first for low-cost candidate discovery, then inspect permitted links; we never interpret a sitemap as a robots override."
3. **Responsible use:** "We don't bypass CAPTCHAs or harvest account information. We consult terms and contact the bank if access is unclear. A live run requires approval; our tests use saved/synthetic fixtures."
4. **Audit:** "Each run records which pages succeeded, were excluded, timed out or hit caps. Discovering a card does not publish it: an administrator reviews proposed changes."

## References

- [RFC 9309 — Robots Exclusion Protocol](https://www.rfc-editor.org/rfc/rfc9309.html)
- [Sitemaps XML protocol](https://www.sitemaps.org/protocol.html)
- [Playwright ingestion learning spike](playwright-ingest.md) (SFT-55)
- [SFT-49 — Polite crawler](https://linear.app/swe444sift/issue/SFT-49)
- [SFT-50 — Candidate discovery](https://linear.app/swe444sift/issue/SFT-50)
