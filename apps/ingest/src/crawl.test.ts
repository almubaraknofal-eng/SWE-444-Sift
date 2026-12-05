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
      options.onEvent?.({ type: "error", url: `${HOST}/broken`, detail: "HTTP 500" });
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
      const status = suspectReason ? "aborted_guard" : "succeeded";
      const error = suspectReason ? `Suspect run: ${suspectReason}` : null;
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
  assert.deepEqual(run?.errors, [{ url: `${HOST}/broken`, detail: "error: HTTP 500" }]);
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
