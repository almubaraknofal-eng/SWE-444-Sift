import assert from "node:assert/strict";
import test from "node:test";
import {
  collapseCandidates,
  createBankCrawler,
  pageKey,
  type BankCrawlerDeps,
  type BankToCrawl,
} from "./crawl.js";
import type { DiscoveryRecord } from "./discovery.js";
import type { Extractor } from "./extract/extractor.js";
import { createMemoryLogger } from "./log.js";
import type { CrawlOptions, CrawlResult } from "./polite-crawler.js";
import { parseRobots } from "./robots.js";

const HOST = "https://bank.example";
const bank: BankToCrawl = {
  id: "bank_1",
  slug: "example",
  nameEn: "Example",
  homepageUrl: `${HOST}/`,
  crawlCadenceDays: 7,
  entryUrls: [{ url: `${HOST}/cards`, locale: "en" }],
  lastRun: null,
};
const candidate = (
  url: string,
  stage: DiscoveryRecord["stage"] = "heuristic",
): DiscoveryRecord => ({
  url,
  stage,
  decision: "candidate",
  reason: "test",
  foundOn: `${HOST}/cards`,
});

test("one page reached three ways is one candidate, the others kept as duplicates (S-43)", () => {
  assert.equal(pageKey(`${HOST}/cards/gold/`), `${HOST}/cards/gold`);
  assert.equal(pageKey(`${HOST}/`), `${HOST}/`);
  const pages = collapseCandidates(
    [
      candidate(`${HOST}/cards/gold`),
      candidate(`${HOST}/cards/gold/`),
      candidate(`${HOST}/cards/gold`),
      candidate(`${HOST}/cards/silver`),
    ],
    [{ url: `${HOST}/cards/gold/`, depth: 1, html: "<p>gold</p>", links: [] }],
  );
  assert.deepEqual(pages, [
    { url: `${HOST}/cards/gold`, duplicateUrls: [`${HOST}/cards/gold/`], html: "<p>gold</p>" },
    { url: `${HOST}/cards/silver`, duplicateUrls: [], html: null },
  ]);
});

function harness(overrides: Partial<BankCrawlerDeps> = {}, suspectReason?: string) {
  const finished: Array<import("@sift/db").FinishCrawlRun> = [];
  const crawls: CrawlOptions[] = [];
  const recorded: Array<{ url: string; duplicateUrls: string[]; origin?: string }> = [];
  const verified: string[] = [];
  const listing = `<a href="${HOST}/cards/gold">Gold credit card</a><a href="${HOST}/cards/gold/?utm_source=x">Gold</a>`;
  const deps: BankCrawlerDeps = {
    startRun: async () => ({ started: true, runId: "run_1" }),
    finishRun: async (_id, result) => {
      finished.push(result);
    },
    crawl: async (options): Promise<CrawlResult> => {
      crawls.push(options);
      if (options.maxDepth === 0) {
        // The follow-up fetch of a sitemap-only candidate.
        return {
          status: "completed",
          pages: options.entryUrls.map((url) => ({
            url,
            depth: 0,
            html: `<p>${url}</p>`,
            links: [],
          })),
          sitemaps: [],
          events: [],
          robots: parseRobots(""),
          pageCapHit: false,
          depthCapHit: false,
        };
      }
      return {
        status: "completed",
        pages: [
          {
            url: `${HOST}/cards`,
            depth: 0,
            html: listing,
            links: [{ url: `${HOST}/cards/gold`, text: "Gold credit card" }],
          },
          { url: `${HOST}/cards/gold`, depth: 1, html: "<h1>Gold credit card</h1>", links: [] },
        ],
        sitemaps: [
          {
            url: `${HOST}/sitemap.xml`,
            xml: `<urlset><url><loc>${HOST}/cards/gold/</loc></url><url><loc>${HOST}/credit-cards/platinum</loc></url></urlset>`,
          },
        ],
        events: [],
        robots: parseRobots(""),
        pageCapHit: false,
        depthCapHit: false,
      };
    },
    saveDiscovery: async () => undefined,
    identityKey: (url: string) => url,
    plan: async () => ({
      skipKeys: new Set<string>(),
      origin: "first_crawl",
    }),
    reconcile: async (input) => {
      const reason = input.coverageIssue ?? suspectReason;
      const status = reason ? "aborted_guard" : "succeeded";
      const error = reason ? `Suspect run: ${reason}` : null;
      const { requestsCreated } = input.stats;
      finished.push({ ...input.stats, status, error });
      if (status === "succeeded") verified.push(...input.unchangedCardIds);
      return { status, error, requestsCreated };
    },
    extractor: {
      id: "fake",
      extract: async () => {
        throw new Error("unused");
      },
    } as Extractor,
    record: async (page) => {
      recorded.push({ url: page.url, duplicateUrls: page.duplicateUrls, origin: page.origin });
      return { created: true };
    },
    ...overrides,
  };
  return { deps, finished, crawls, recorded, verified };
}

test("a run crawls, discovers, fetches sitemap-only candidates, records one request per page", async () => {
  const h = harness();
  const outcome = await createBankCrawler(h.deps)(bank, {
    signal: new AbortController().signal,
    log: createMemoryLogger(),
  });
  assert.equal(outcome.status, "completed");
  // Gold was found three ways (sitemap with a slash, a link, a tracked link): one request, and
  // the first URL found (the sitemap's) carries the other.
  assert.deepEqual(
    h.recorded.map((r) => r.url),
    [`${HOST}/cards/gold/`, `${HOST}/credit-cards/platinum`],
  );
  assert.deepEqual(h.recorded[0]?.duplicateUrls, [`${HOST}/cards/gold`]);
  // The platinum page came only from the sitemap: fetched once, depth 0, same signal.
  const followUp = h.crawls.find((c) => c.maxDepth === 0);
  assert.deepEqual(followUp?.entryUrls, [`${HOST}/credit-cards/platinum`]);
  const [run] = h.finished;
  assert.equal(run?.status, "succeeded");
  assert.equal(run?.candidatesFound, 2);
  assert.equal(run?.requestsCreated, 2);
  assert.deepEqual(run?.errors, []);
});

test("deliberate follow-up depth zero and recovered retries preserve coverage", async () => {
  const h = harness();
  const crawl = h.deps.crawl;
  h.deps.crawl = async (options) => {
    const result = await crawl(options);
    if (options.maxDepth === 0) {
      result.depthCapHit = true;
      result.events.push(
        { type: "cap", limit: "depth", url: HOST, detail: "Maximum link depth 0 reached" },
        { type: "excluded", linked: true, url: HOST, detail: "robots.txt disallowed" },
      );
    } else {
      result.events.push({ type: "retry", url: HOST, detail: "HTTP 503" });
    }
    return result;
  };
  await createBankCrawler(h.deps)(bank, {
    signal: new AbortController().signal,
    log: createMemoryLogger(),
  });
  assert.equal(h.finished[0]?.status, "succeeded");
});

test("coverage signals mark runs suspect even when the same candidates were found", async (t) => {
  const checks = {
    "page cap": (crawl: CrawlResult) => {
      crawl.pageCapHit = true;
    },
    "depth cap": (crawl: CrawlResult) => {
      crawl.depthCapHit = true;
    },
    "sitemap cap": (crawl: CrawlResult) => {
      crawl.events.push({ type: "cap", limit: "sitemaps", url: HOST, detail: "sitemap cap" });
    },
    "HTTP 503": (crawl: CrawlResult) => {
      crawl.events.push({ type: "error", url: HOST, detail: "HTTP 503" });
    },
    "robots.txt disallowed": (crawl: CrawlResult) => {
      crawl.events.push({ type: "excluded", url: HOST, detail: "robots.txt disallowed" });
    },
    "render incompletely settled": (crawl: CrawlResult) => {
      crawl.events.push({
        type: "render_timeout",
        url: HOST,
        detail: "render incompletely settled",
      });
    },
    "classifications are still pending": (crawl: CrawlResult) => {
      crawl.pages[0]?.links.push({ url: `${HOST}/debit-cards`, text: "Debit card" });
    },
    "robots.txt excluded a sitemap candidate": (crawl: CrawlResult) => {
      crawl.robots = parseRobots("User-agent: *\nDisallow: /credit-cards/blocked");
      crawl.sitemaps.push({
        url: `${HOST}/additional.xml`,
        xml: `<urlset><url><loc>${HOST}/credit-cards/blocked</loc></url></urlset>`,
      });
    },
  };
  for (const [reason, damage] of Object.entries(checks)) {
    await t.test(reason, async () => {
      const h = harness({ record: async () => ({ created: false, unchangedCardId: "gold" }) });
      const crawl = h.deps.crawl;
      h.deps.crawl = async (options) => {
        const result = await crawl(options);
        if (options.maxDepth !== 0) damage(result);
        return result;
      };
      await createBankCrawler(h.deps)(bank, {
        signal: new AbortController().signal,
        log: createMemoryLogger(),
      });
      assert.equal(h.finished[0]?.candidatesFound, 2);
      assert.equal(h.finished[0]?.status, "aborted_guard");
      assert.ok(h.finished[0]?.error?.includes(reason));
      assert.deepEqual(h.verified, []);
    });
  }
});

test("a candidate missing from the follow-up fetch makes the run suspect", async () => {
  const h = harness();
  const crawl = h.deps.crawl;
  h.deps.crawl = async (options) => {
    const result = await crawl(options);
    if (options.maxDepth === 0) result.pages = [];
    return result;
  };
  await createBankCrawler(h.deps)(bank, {
    signal: new AbortController().signal,
    log: createMemoryLogger(),
  });
  assert.equal(h.finished[0]?.status, "aborted_guard");
  assert.match(h.finished[0]?.error ?? "", /no entry page was fetched/);
});

test("unknown robots coverage is persisted as suspect before any catalogue observation", async () => {
  const h = harness();
  const crawl = h.deps.crawl;
  h.deps.crawl = async (options) => ({
    ...(await crawl(options)),
    status: "robots_unavailable",
    robots: null,
    pages: [],
    sitemaps: [],
  });
  await createBankCrawler(h.deps)(bank, {
    signal: new AbortController().signal,
    log: createMemoryLogger(),
  });
  assert.equal(h.finished[0]?.status, "aborted_guard");
  assert.match(h.finished[0]?.error ?? "", /robots.txt could not be read/);
  assert.deepEqual(h.verified, []);
});

test("a bank already being crawled is skipped, not crawled twice", async () => {
  const h = harness({ startRun: async () => ({ started: false, reason: "already_running" }) });
  const outcome = await createBankCrawler(h.deps)(bank, {
    signal: new AbortController().signal,
    log: createMemoryLogger(),
  });
  assert.deepEqual(outcome, { status: "skipped", reason: "already_running" });
  assert.equal(h.crawls.length, 0);
});

test("without an extractor the run still discovers and is recorded, with no requests", async () => {
  const h = harness({ extractor: null });
  await createBankCrawler(h.deps)(bank, {
    signal: new AbortController().signal,
    log: createMemoryLogger(),
  });
  assert.equal(h.recorded.length, 0);
  assert.equal(h.finished[0]?.requestsCreated, 0);
  assert.equal(h.finished[0]?.candidatesFound, 2);
});

test("one failed extraction is recorded with its URL and the run goes on", async () => {
  const h = harness({
    record: async (page) => {
      if (page.url.includes("/cards/gold")) throw new Error("HTTP 429 rate limited");
      return { created: true };
    },
  });
  await createBankCrawler(h.deps)(bank, {
    signal: new AbortController().signal,
    log: createMemoryLogger(),
  });
  const [run] = h.finished;
  assert.equal(run?.status, "succeeded");
  assert.equal(run?.requestsCreated, 1);
  assert.ok(run?.errors.some((e) => e.url.includes("/cards/gold") && /429/.test(e.detail)));
});

test("a crawl that breaks closes the run as failed with the reason, then rethrows", async () => {
  const h = harness({
    crawl: async () => {
      throw new Error("DNS lookup failed");
    },
  });
  await assert.rejects(
    createBankCrawler(h.deps)(bank, {
      signal: new AbortController().signal,
      log: createMemoryLogger(),
    }),
    /DNS/,
  );
  assert.equal(h.finished[0]?.status, "failed");
  assert.equal(h.finished[0]?.error, "DNS lookup failed");
});

test("unchanged pages of known cards are not re-extracted; the rest say re-check", async () => {
  const reconciled: Array<{ url: string; contentHash: string | null }> = [];
  // The run finds /cards/gold/ and /cards/gold as one page; the card is known by the second.
  const h = harness({
    plan: async (input) => {
      reconciled.push(...input.found);
      return {
        skipKeys: new Set([`${HOST}/cards/gold`]),
        origin: "recheck",
      };
    },
  });
  await createBankCrawler(h.deps)(bank, {
    signal: new AbortController().signal,
    log: createMemoryLogger(),
  });
  assert.deepEqual(h.recorded, [
    { url: `${HOST}/credit-cards/platinum`, duplicateUrls: [], origin: "recheck" },
  ]);
  // Every find is handed over with the hash of what was fetched, for the unchanged check.
  assert.equal(reconciled.length, 2);
  assert.ok(
    reconciled.every((f) => typeof f.contentHash === "string" && f.contentHash.length === 64),
  );
});

test("a suspect run is closed as aborted_guard and alerts, with nothing else lost", async () => {
  const log = createMemoryLogger();
  const h = harness({}, "found 2 card page(s), last successful run found 10");
  await createBankCrawler(h.deps)(bank, { signal: new AbortController().signal, log });
  assert.equal(h.finished[0]?.status, "aborted_guard");
  assert.match(h.finished[0]?.error ?? "", /Suspect run: found 2/);
  assert.ok(log.lines.some((l) => l.event === "run.suspect" && l.level === "error"));
});

test("a published card whose re-read page says the same thing is verified, unless suspect", async () => {
  const unchanged = (suspect: boolean) =>
    harness(
      {
        record: async (page) =>
          page.url.includes("/cards/gold")
            ? { created: false, unchangedCardId: "card_gold" }
            : { created: true },
      },
      suspect ? "collapsed" : undefined,
    );
  const ok = unchanged(false);
  await createBankCrawler(ok.deps)(bank, {
    signal: new AbortController().signal,
    log: createMemoryLogger(),
  });
  assert.deepEqual(ok.verified, ["card_gold"]);
  assert.equal(ok.finished[0]?.requestsCreated, 1);
  const bad = unchanged(true);
  await createBankCrawler(bad.deps)(bank, {
    signal: new AbortController().signal,
    log: createMemoryLogger(),
  });
  assert.deepEqual(bad.verified, []);
});

test("shutdown after extraction records failure without finalizing catalogue observations", async () => {
  const controller = new AbortController();
  const reconcile = async () => {
    throw new Error("finalization must not run");
  };
  const h = harness({
    reconcile,
    record: async () => {
      controller.abort();
      return { created: true };
    },
  });
  await assert.rejects(
    createBankCrawler(h.deps)(bank, {
      signal: controller.signal,
      log: createMemoryLogger(),
    }),
    { name: "AbortError" },
  );
  assert.equal(h.finished[0]?.status, "failed");
  assert.equal(h.finished.length, 1);
});
