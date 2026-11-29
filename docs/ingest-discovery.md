# SFT-50 — Three-stage card-page discovery

The ingestion worker discovers **possible** card pages; it never publishes a card. Use only the results of the SFT-49 robots-aware crawler, after checking the official registered bank hostname.

1. **Sitemap first.** Inspect already-fetched XML URL-set entries, keep only in-scope URLs allowed by robots.txt, and select card-like paths.
2. **Heuristics next.** Inspect links from fetched HTML, using card-related URL patterns and English/Arabic link text. De-duplicate previously found sitemap candidates.
3. **AI last.** Send ambiguous links through an injected CardPageClassifier interface. Decisions carry the stage, outcome, reason and optional confidence; classifier failures remain explicitly **pending**, never automatically accepted.

No AI provider key, model, or budget is assumed. Linear SFT-61 owns the provider choice. Without that dependency the first two stages work, but ambiguous URLs are recorded as pending. SFT-49 is also required, and the ingestion worker/scheduler (SFT-52) and administrator run-record UI (SFT-60) are not implemented in this change.

## Integration

Import crawlBank from apps/ingest/src/polite-crawler.ts and discoverCardPages from apps/ingest/src/discovery.ts. Provide the bank's approved entryUrls to crawlBank, then call discoverCardPages(crawlResult, { hostname: "bank.example.test" }). Use an approved CardPageClassifier only after SFT-61 makes it available.

The output has two arrays: candidates (accepted candidates) and decisions (the full audit trail, including rejected and pending URLs). A future worker should persist those decisions against a CrawlRun and present them to administrators, with each entry's stage visible. **Do not report SFT-50's administrator-visibility criterion as complete until that integration is verified.**

The unit tests use synthetic URLs and injected classifier stubs. They do not call public banks or external AI endpoints. Sitemap XML parsing is intentionally bounded and covers URL sets; nested sitemap indexes must be expanded under the same crawl policy in the production worker.

Related: [Linear SFT-50](https://linear.app/swe444sift/issue/SFT-50), [SFT-49 crawler](https://linear.app/swe444sift/issue/SFT-49), [SFT-61 provider](https://linear.app/swe444sift/issue/SFT-61).
