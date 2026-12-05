# SFT-54 (K-9): Responsible bank-site crawling

**Scope.** This is the crawl policy for Sift's credit-card discovery worker. It is not a general-purpose scraper. The policy is implemented by the SFT-49 crawler (`apps/ingest/src/polite-crawler.ts`, `apps/ingest/src/robots.ts`) and used by page discovery in SFT-50. None of the examples below contact a live bank site.

## Policy at a glance

Every number in this table is a constant in the SFT-49 crawler.

| Rule               | What Sift does                                                                                                                                                                                  | Why                                                                    |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Crawl targets      | Starts only from URLs registered for an approved bank. Crawls **one HTTPS hostname per run** and follows only links on that hostname.                                                           | Never wander onto third-party or unrelated sites                       |
| Identification     | Sends `User-Agent: SiftResearchBot/0.1 (+https://github.com/sweabdullah/SWE-444-Sift)` on **every** request, including robots.txt, sitemaps and retries                                         | The bank can see who we are and how to reach us                        |
| robots.txt         | Fetches `/robots.txt` before any page. Applies the group for `SiftResearchBot` (or `*` if there is none). The longest matching rule wins, and Allow wins a tie (RFC 9309).                      | Honour the publisher's stated restrictions                             |
| robots.txt missing | **404 or 410**: no rules were published, so all paths are allowed                                                                                                                               | RFC 9309 says a crawler MAY crawl when robots.txt is unavailable (4xx) |
| robots.txt fails   | **Any other status** (401, 403, 429, other 4xx, 5xx), a timeout, a redirect off the host, or a body over 1 MB: **the run stops for that host** (fail closed)                                    | Stricter than RFC 9309 on purpose (see below)                          |
| Spacing            | At least **2 s between request starts on the host**, counting robots.txt, sitemaps, retries and redirects                                                                                       | Keep the load on a bank negligible                                     |
| Limits             | Link depth **3** (entry page = depth 0), **200 page fetches** per run, at most **5 sitemap files**, at most **5 redirects** per URL, responses capped at **1 MB**, **10 s** timeout per request | A run always ends, and ends quickly                                    |
| Retries            | Retries a timeout, network error, 408, 429 or 5xx **at most 2 times**, backing off 2 s and then 4 s. After that it logs an error and moves on to other pages.                                   | A failing page cannot cause an endless or aggressive run               |
| Redirects          | Followed manually, one hop at a time. Each target is re-checked against the host, HTTPS and robots.txt before it is fetched.                                                                    | A redirect cannot be used to escape the boundary                       |
| Never              | Log in, use credentials, solve or bypass CAPTCHAs, evade a WAF or rate limit, call private APIs, or collect personal data                                                                       | We read public product pages, nothing else                             |

### Where Sift is stricter than RFC 9309, and why

RFC 9309 §2.3.1.3 says that if robots.txt returns any 4xx status ("unavailable"), the crawler MAY access any resource. That includes 401 and 403. §2.3.1.4 says that on a 5xx status or a network failure ("unreachable"), the crawler MUST assume complete disallow. Sift treats only 404 and 410 as "no rules". It treats 401, 403 and 429 like a 5xx. A bank that answers 403 to a bot asking for robots.txt is most likely blocking bots. A 429 means "slow down", not "no rules", and Google likewise excludes 429 from its "4xx means no robots.txt" rule. RFC 9309 also says a crawler SHOULD follow at least five redirects for robots.txt, even to another host. Sift follows up to five, but only on the same host. A cross-host redirect stops the run.

RFC 9309 requires a parser to handle **at least 500 KiB** of robots.txt (§2.5). Sift's 1 MB response cap is above that minimum. Crawlers MAY cache robots.txt, but SHOULD NOT reuse a cached copy for more than 24 hours (§2.4). Sift fetches robots.txt fresh at the start of every run, so it never relies on an old permission.

## Robots rules: a synthetic walk-through

The fixture [`apps/ingest/fixtures/synthetic/robots.txt`](../apps/ingest/fixtures/synthetic/robots.txt) contains:

```text
User-agent: SiftResearchBot
Disallow: /private/
Disallow: /cards/internal/
Allow: /cards/internal/public-overview
Sitemap: https://bank.example.test/sitemap.xml

User-agent: *
Disallow: /account/
```

For `SiftResearchBot`:

| Path                              | Result      | Reason                                                                                                                        |
| --------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `/cards/gold`                     | allowed     | No rule matches. The default is allow.                                                                                        |
| `/private/customer`               | disallowed  | `Disallow: /private/` matches                                                                                                 |
| `/cards/internal/offer`           | disallowed  | `Disallow: /cards/internal/` matches                                                                                          |
| `/cards/internal/public-overview` | allowed     | Both rules match. The Allow is longer (31 vs 16 octets), so it wins.                                                          |
| `/account/settings`               | **allowed** | Only the `*` group disallows `/account/`. A crawler that has its own group ignores `*` completely. The groups are not merged. |

The last row surprises people, so it is worth stating plainly. User-agent matching is case-insensitive. If several groups name our bot, their rules are combined. The `*` group is used **only** when no group names us (RFC 9309 §2.2.1). Rules match the URL path and query, never the link text. `*` matches any characters and a trailing `$` anchors the end of the URL. Matching works on percent-encoded paths. Do not reimplement it with `pathname.includes()`.

**Crawl-delay** is not part of RFC 9309, and Google ignores it. Sift does not read it. Our 2 s spacing is a fixed minimum. If a bank asks us to go slower, an operator raises `MIN_HOST_DELAY_MS` for that bank. `Sitemap:` lines in robots.txt are discovery hints. They are not permission to fetch anything.

## Sitemaps

The fixture [`sitemap.xml`](../apps/ingest/fixtures/synthetic/sitemap.xml) lists `/cards/gold` and `/cards/platinum`, which are candidate card pages, and `/about`, which is not a card page. Discovery (SFT-50) has to filter out entries like `/about`.

The protocol, from [sitemaps.org](https://www.sitemaps.org/protocol.html):

- A `<urlset>` file holds `<url><loc>…</loc></url>` entries. `<lastmod>`, `<changefreq>` and `<priority>` are optional hints.
- Each file has a limit of **50,000 URLs and 50 MB (52,428,800 bytes) uncompressed**, and the limit still applies when the file is gzipped. Larger sites split their URLs across several files and list them in a **sitemap index** (`<sitemapindex><sitemap><loc>…`), which can name up to 50,000 sitemaps.
- An index lists sitemaps, not other indexes. Google explicitly does not support nested index files.
- A sitemap may only list URLs on its own host and protocol, and below its own path. The one exception is a sitemap that the target host's robots.txt points to.

How Sift uses sitemaps: it fetches the `Sitemap:` URLs from robots.txt plus `/sitemap.xml`. It keeps only URLs on the approved host, reads at most 5 files, and rejects anything over 1 MB. A fully loaded 50 MB sitemap is therefore refused rather than parsed, which is the safe failure. Every sitemap fetch, and every URL a sitemap names, still goes through robots.txt and the host check. **A sitemap never overrides robots.txt.**

## URL canonicalisation

Before deduplicating or matching URLs, `canonicalUrl()`:

- rejects anything that is not `https:`, has credentials in the URL, uses a non-443 port, or points at `localhost` or a raw IP address;
- drops the `#fragment`;
- removes tracking parameters (`utm_*`, `gclid`, `fbclid`, `msclkid`);
- sorts the remaining query parameters. The WHATWG `URL` parser has already lowercased the scheme and host.

Meaningful query parameters are kept, so two genuinely different card pages are never collapsed into one. The original URL is kept for provenance. A `<link rel="canonical">` on a page is a hint from the page. It is not trusted until its host has been checked.

## When to use a headless browser

Try the plain HTTP response first. If it already contains the card content, **don't launch a browser**: a plain fetch is faster, cheaper and lighter on the bank. Use Playwright only when a permitted page builds its content with JavaScript. Every request the browser makes (scripts, XHR, images) must obey the same host, robots.txt and spacing rules, and a browser must never be used to get past an access control. See [playwright-ingest.md](playwright-ingest.md) (SFT-55).

## Legal and terms of service

This section is ethical and technical guidance from students. It is **not legal advice**, and nothing here has been reviewed by a lawyer.

- **robots.txt is not permission.** RFC 9309 says its rules "are not a form of access authorization". A page being allowed by robots.txt does not mean we may use it. A page being public does not override a bank's terms of use, copyright, or a direct request to stop.
- **Terms of use.** Before the first live run against a bank, the Product Owner reads that bank's website terms of use and records whether they restrict automated access or reuse of content. If they do, or if it is unclear, we do not crawl that bank. We ask the bank or enter its cards by hand.
- **Personal data.** Saudi Arabia's Personal Data Protection Law (PDPL, Royal Decree M/19 of 9/2/1443H, amended by M/148 of 5/9/1444H, in force from 14 September 2023 with a one-year compliance period, so fully enforced since September 2024; regulator: SDAIA) governs the processing of personal data. Sift collects published product terms (fees, rates and rewards), which are not personal data. We still never collect pages behind a login, and we do not keep names or contact details that happen to appear on a page. The PDPL's details and exemptions are outside what this team can assess, so we stay well clear of personal data.
- **Unauthorised access.** The Saudi Anti-Cyber Crime Law (Royal Decree M/17 of 8/3/1428H) makes unauthorised access to a website or information system an offence. This is the reason for the "Never" row above: no logins, no bypassing a block, no evading controls.
- **Copyright.** We store only what extraction and audit need. We do not republish a bank's pages, and every figure on Sift links back to the bank's own page.
- **If a bank objects** or starts blocking us, we stop crawling that bank immediately and escalate to the Product Owner.

## Defending the crawler in five minutes

1. **What it touches:** "One approved bank hostname per run, starting from URLs an admin registered. It identifies itself on every request with a link to this repository."
2. **How gently:** "At least two seconds between requests, at most 200 pages and depth 3, at most two retries with backoff, 10-second timeouts. One run is a few minutes of trickle traffic."
3. **Whose rules:** "It reads robots.txt first and follows RFC 9309. Where the RFC allows something risky, such as crawling after a 403, we stop instead. Sitemaps are hints and never override robots.txt."
4. **What it won't do:** "No logins, no CAPTCHA or WAF bypass, no personal data. robots.txt is not permission, so we check each bank's terms and stop if a bank objects."
5. **Accountability:** "Every run logs each page as fetched, excluded, retried, errored or capped. Finding a card publishes nothing. An administrator reviews every proposed change, and tests run only on saved or synthetic fixtures."

## References

- [RFC 9309: Robots Exclusion Protocol](https://www.rfc-editor.org/rfc/rfc9309.html)
- [Google: How Google interprets the robots.txt specification](https://developers.google.com/search/docs/crawling-indexing/robots/robots_txt)
- [sitemaps.org protocol](https://www.sitemaps.org/protocol.html)
- [Google: Manage large sitemaps with sitemap index files](https://developers.google.com/search/docs/crawling-indexing/sitemaps/large-sitemaps)
- [CMS: Data protection and cyber security laws in Saudi Arabia (PDPL)](https://cms.law/en/int/expert-guides/cms-expert-guide-to-data-protection-and-cyber-security-laws/saudi-arabia)
- [Anti-Cyber Crime Law (WIPO Lex)](https://www.wipo.int/wipolex/en/legislation/details/14570)
- [playwright-ingest.md](playwright-ingest.md) (SFT-55), [SFT-49](https://linear.app/swe444sift/issue/SFT-49), [SFT-50](https://linear.app/swe444sift/issue/SFT-50)
