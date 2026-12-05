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

function harness(overrides: Partial<BankCrawlerDeps> = {}) {
  const finished: Array<import("@sift/db").FinishCrawlRun> = [];
  const assessments: Array<Parameters<BankCrawlerDeps["completeRun"]>[2]> = [];
  const crawls: CrawlOptions[] = [];
  const recorded: Array<{ url: string; duplicateUrls: string[] }> = [];
  const listing = `<a href="${HOST}/cards/gold">Gold credit card</a><a href="${HOST}/cards/gold/?utm_source=x">Gold</a>`;
  const deps: BankCrawlerDeps = {
    startRun: async () => ({ started: true, runId: "run_1" }),
    finishRun: async (_id, result) => {
      finished.push(result);
    },
    completeRun: async (_id, result, presence) => {
      assessments.push(presence);
      const status = presence.incompleteReason ? "aborted_guard" : "succeeded";
      finished.push({ ...result, status, error: presence.incompleteReason });
      return { status, requestsCreated: result.requestsCreated };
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
    extractor: {
      id: "fake",
      extract: async () => {
        throw new Error("unused");
      },
    } as Extractor,
    record: async (page) => {
      recorded.push({ url: page.url, duplicateUrls: page.duplicateUrls });
      return true;
    },
    ...overrides,
  };
  return { deps, finished, crawls, recorded, assessments };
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
  const [assessment] = h.assessments;
  assert.deepEqual(assessment?.foundUrls, [
    `${HOST}/cards/gold/`,
    `${HOST}/credit-cards/platinum`,
    `${HOST}/cards/gold`,
  ]);
  assert.equal(assessment?.coversUrl(`${HOST}/cards/titanium`), true);
  assert.equal(assessment?.coversUrl("https://other.example/cards/titanium"), false);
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
      return true;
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
  assert.equal(h.assessments.length, 0);
});

test("limited primary coverage reaches the guard and reports a suspect outcome", async () => {
  const h = harness({ extractor: null });
  const crawl = h.deps.crawl;
  h.deps.crawl = async (options) => ({ ...(await crawl(options)), pageCapHit: true });
  const outcome = await createBankCrawler(h.deps)(bank, {
    signal: new AbortController().signal,
    log: createMemoryLogger(),
  });
  assert.equal(outcome.status, "aborted_guard");
  assert.match(h.assessments[0]?.incompleteReason ?? "", /coverage limit/);
});

test("a shutdown after discovery never assesses absences", async () => {
  const controller = new AbortController();
  const h = harness({ extractor: null, saveDiscovery: async () => controller.abort() });
  await assert.rejects(
    createBankCrawler(h.deps)(bank, {
      signal: controller.signal,
      log: createMemoryLogger(),
    }),
  );
  assert.equal(h.assessments.length, 0);
  assert.equal(h.finished[0]?.status, "failed");
});
