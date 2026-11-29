import assert from "node:assert/strict";
import test from "node:test";
import { parseRobots, robotsAllows } from "./robots.js";
import {
  CRAWLER_USER_AGENT,
  canonicalUrl,
  crawlBank,
  extractLinks,
  type Fetcher,
} from "./polite-crawler.js";

const origin = "https://bank.example.test";
const policyText = [
  "User-agent: SiftResearchBot",
  "Disallow: /private/",
  "Disallow: /cards/internal/",
  "Allow: /cards/internal/public-overview",
  "Sitemap: https://bank.example.test/sitemap.xml",
  "User-agent: *",
  "Disallow: /account/",
].join("\n");

function mock(
  data: Record<string, { status?: number; body?: string; location?: string }>,
  calls: Array<{ url: string; time: number; ua: string }>,
  now: () => number,
): Fetcher {
  return async (url, options) => {
    calls.push({ url, time: now(), ua: options.headers["User-Agent"] ?? "" });
    const response = data[url] ?? { status: 404 };
    return {
      status: response.status ?? 200,
      headers: {
        get: (key: string) =>
          key.toLowerCase() === "location" ? (response.location ?? null) : null,
      },
      text: async () => response.body ?? "",
    };
  };
}

function fixture(
  pages: Record<string, { status?: number; body?: string; location?: string }>,
  caps: { maxPages?: number; maxDepth?: number } = {},
) {
  let timestamp = 10000;
  const calls: Array<{ url: string; time: number; ua: string }> = [];
  const fetcher = mock(
    { [origin + "/robots.txt"]: { body: policyText }, ...pages },
    calls,
    () => timestamp,
  );
  return {
    calls,
    run: () =>
      crawlBank({
        entryUrls: [origin + "/"],
        fetcher,
        now: () => timestamp,
        sleep: async (ms) => {
          timestamp += ms;
        },
        ...caps,
      }),
  };
}

test("robots.txt rules: specific group, exceptions, and anchored wildcard", () => {
  const policy = parseRobots(policyText);
  assert.equal(robotsAllows(policy, origin + "/private/customer"), false);
  assert.equal(robotsAllows(policy, origin + "/cards/internal/a"), false);
  assert.equal(robotsAllows(policy, origin + "/cards/internal/public-overview"), true);
  assert.equal(robotsAllows(policy, origin + "/account/a"), true);
  const wildcard = parseRobots("User-agent: *\nDisallow: /*.pdf$");
  assert.equal(robotsAllows(wildcard, origin + "/fees.pdf"), false);
  assert.equal(robotsAllows(wildcard, origin + "/fees.pdf?lang=ar"), true);
});

test("crawler enforces robots, identifies itself, observes delay, loads sitemap", async () => {
  const demo = fixture({
    [origin + "/"]: {
      body: '<a href="/cards/gold">Gold</a><a href="/private/data">Private</a>',
    },
    [origin + "/cards/gold"]: { body: "<h1>Gold card</h1>" },
    [origin + "/sitemap.xml"]: {
      body: "<urlset><url><loc>https://bank.example.test/cards/gold</loc></url></urlset>",
    },
  });
  const result = await demo.run();
  assert.equal(result.status, "completed");
  assert.deepEqual(
    result.pages.map((page) => page.url),
    [origin + "/", origin + "/cards/gold"],
  );
  assert.equal(result.sitemaps.length, 1);
  assert.ok(result.events.some((event) => event.type === "excluded"));
  assert.equal(
    demo.calls.some((call) => call.url.includes("/private/")),
    false,
  );
  assert.ok(demo.calls.every((call) => call.ua === CRAWLER_USER_AGENT));
  for (let i = 1; i < demo.calls.length; i++) {
    assert.ok((demo.calls[i]?.time ?? 0) - (demo.calls[i - 1]?.time ?? 0) >= 2000);
  }
});

test("inaccessible robots.txt fails closed", async () => {
  const demo = fixture({ [origin + "/robots.txt"]: { status: 403 } });
  const result = await demo.run();
  assert.equal(result.status, "robots_unavailable");
  assert.equal(result.pages.length, 0);
  assert.deepEqual(
    demo.calls.map((call) => call.url),
    [origin + "/robots.txt"],
  );
});

test("depth and page caps prevent unbounded crawling", async () => {
  const chain: Record<string, { body: string }> = {};
  for (let i = 0; i < 5; i++) {
    chain[origin + (i === 0 ? "/" : "/" + i)] = {
      body: '<a href="/' + (i + 1) + '">Next</a>',
    };
  }
  const depth = await fixture(chain).run();
  assert.equal(depth.depthCapHit, true);
  assert.equal(depth.pages.length, 4);
  const capped = fixture(chain, { maxPages: 2 });
  const result = await capped.run();
  assert.equal(result.pageCapHit, true);
  assert.equal(result.pages.length, 2);
  assert.ok(!capped.calls.some((call) => call.url.endsWith("/2")));
});

test("timeouts get at most two retries; failures do not abort subsequent pages", async () => {
  let timestamp = 0;
  const calls: Array<{ url: string; time: number; ua: string }> = [];
  const baseline = mock(
    {
      [origin + "/robots.txt"]: { body: "" },
      [origin + "/"]: { body: '<a href="/bad">Bad</a><a href="/good">Good</a>' },
      [origin + "/good"]: { body: "OK" },
    },
    calls,
    () => timestamp,
  );
  const fetcher: Fetcher = async (url, options) => {
    if (url.endsWith("/bad")) {
      calls.push({ url, time: timestamp, ua: options.headers["User-Agent"] ?? "" });
      throw new Error("timeout");
    }
    return baseline(url, options);
  };
  const result = await crawlBank({
    entryUrls: [origin + "/"],
    fetcher,
    now: () => timestamp,
    sleep: async (ms) => {
      timestamp += ms;
    },
  });
  assert.equal(calls.filter((call) => call.url.endsWith("/bad")).length, 3);
  assert.ok(result.events.some((event) => event.type === "error" && event.url.endsWith("/bad")));
  assert.ok(result.pages.some((page) => page.url.endsWith("/good")));
});

test("redirects never escape the host or enter robots-excluded paths", async () => {
  const demo = fixture({
    [origin + "/"]: { body: '<a href="/blocked">B</a><a href="/external">E</a>' },
    [origin + "/blocked"]: { status: 302, location: "/private/customer" },
    [origin + "/external"]: { status: 302, location: "https://evil.example.test/cards" },
  });
  const result = await demo.run();
  assert.equal(result.pages.length, 1);
  assert.ok(!demo.calls.some((call) => call.url.includes("/private/customer")));
  assert.ok(!demo.calls.some((call) => call.url.includes("evil.example.test")));
});

test("safe canonical URLs preserve meaningful queries and reject IPs/credentials", () => {
  assert.equal(
    canonicalUrl(origin + "/cards?utm_source=mail&lang=ar#top"),
    origin + "/cards?lang=ar",
  );
  assert.equal(canonicalUrl("http://bank.example.test"), null);
  assert.equal(canonicalUrl("https://127.0.0.1/"), null);
  assert.equal(canonicalUrl("https://x:y@bank.example.test/"), null);
  assert.deepEqual(
    extractLinks('<a href="/cards?lang=ar&amp;utm_medium=x">Gold</a>', origin + "/"),
    [{ url: origin + "/cards?lang=ar", text: "Gold" }],
  );
});
