# SFT-50: Three-stage card-page discovery

The ingestion worker discovers **possible** card pages. It never publishes a card. It works only on the output of the SFT-49 robots-aware crawler (`crawlBank`), which fetches the bank's sitemaps and pages on the registered hostname. Discovery considers only URLs on that hostname that robots.txt allows.

1. **Sitemap first.** The crawler fetches the sitemaps that robots.txt lists, then `/sitemap.xml`. It expands sitemap indexes into their child sitemaps, decompresses `.xml.gz` files, and fetches at most 10 files. Each sitemap URL with a card URL pattern becomes a `sitemap` candidate. The parser (`src/sitemap.ts`) never resolves entities or a DTD. Malformed or truncated XML yields the complete entries it contains. A sitemap is usable when it lists at least one allowed URL on the host (`sitemapUsable`).
2. **Heuristics next.** Links on crawled pages that the sitemap did not already list are checked for card URL patterns (`/cards/`, `credit-card`, decoded Arabic paths such as `/بطاقات-ائتمانية/`) and card link text, in English and Arabic. Strong matches become `heuristic` candidates. Account, login and site pages are skipped. Links with no card signal are counted (`linksWithoutSignal`), not recorded one by one.
3. **AI last.** URLs with only a weak signal go to a `CardPageClassifier`: words like offer, rewards, platinum, miles or عروض, or a card that may be debit or prepaid. These URLs can come from the sitemap or from a link. The classifier answers `card`, `not_card` or `unsure`, with a confidence and a reason. The answer becomes a `candidate`, `rejected` or `pending` record that carries the classifier's `id`. A thrown error, a malformed answer, or a run past `MAX_AI_CLASSIFICATIONS` (50) leaves the URL `pending`. A URL is never accepted by default.

## The classifier interface

```ts
interface CardPageClassifier {
  readonly id: string; // recorded with every decision
  classify(input: { url: string; linkText: string; html?: string }): Promise<Classification>;
}
```

Until SFT-61 chooses a provider, the default is `deterministicCardPageClassifier` (`deterministic-stub-v1`). It reads the fetched page and counts credit-card terms in English and Arabic: annual fee, credit limit, minimum salary, cash back. Three or more terms make the page a card page. None makes it not a card page. A page the crawl did not fetch is `unsure`, so it stays pending. To use a provider, pass `discoverCardPages(crawl, { hostname, classifier })`. The rest of the pipeline does not change.

## Integration and the administrator's view

```ts
const crawl = await crawlBank({ entryUrls });
const discovery = await discoverCardPages(crawl, { hostname });
await saveDiscoveryCandidates(crawlRun.id, discovery.decisions); // @sift/db
```

`decisions` is the full audit trail: every candidate, rejection and pending URL. Each record has its `stage`, `decision`, `reason`, `foundOn` (the sitemap file or linking page), and for the AI stage its `confidence` and `classifier`. `saveDiscoveryCandidates` stores the trail in `discovery_candidate` against the crawl run. Use `pnpm --filter @sift/db db:discovery <crawlRunId>` to inspect it.

When extraction supplies a verified English product name, include it as `cardName` on the candidate passed to `saveDiscoveryCandidates`. Exact URL matches work as soon as a discovery trail is saved. The current crawler supplies URLs and link text, so name-based proposals require the caller to supply the product name. Administrators can confirm the proposals under **Card URL matches**. Potential changes are recorded for the later field-level diff. [Identity storage and review](../packages/db/SCHEMA.md#card-identity)

The SFT-52 worker will create the `crawl_run` and call these functions.

## Tests

`apps/ingest/src/discovery.test.ts` uses synthetic URLs and classifier stubs. It never calls a real bank or AI endpoint. `packages/db/test/discovery.test.ts` checks persistence against CI's database.

Related: [Linear SFT-50](https://linear.app/swe444sift/issue/SFT-50), [SFT-49 crawler](https://linear.app/swe444sift/issue/SFT-49), [SFT-61 provider](https://linear.app/swe444sift/issue/SFT-61).
