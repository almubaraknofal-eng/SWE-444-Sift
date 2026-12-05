import assert from "node:assert/strict";
import test from "node:test";
import { parseRobots, robotsAllows } from "./robots.js";
import {
  CRAWLER_USER_AGENT,
  HostPacer,
  MAX_PAGES_PER_RUN,
  canonicalUrl,
  crawlBank,
  extractLinks,
  type CrawlEvent,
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

type Reply = { status?: number; body?: string; location?: string };
type Call = { url: string; time: number; ua: string };

function mock(data: Record<string, Reply>, calls: Call[], now: () => number): Fetcher {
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
  pages: Record<string, Reply>,
  caps: { maxPages?: number; maxDepth?: number } = {},
  robots = policyText,
) {
  let timestamp = 10000;
  const calls: Call[] = [];
  const sleeps: number[] = [];
  const fetcher = mock(
    { [origin + "/robots.txt"]: { body: robots }, ...pages },
    calls,
    () => timestamp,
  );
  return {
    calls,
    sleeps,
    run: (onEvent?: (event: CrawlEvent) => void) =>
      crawlBank({
        entryUrls: [origin + "/"],
        fetcher,
        pacer: new HostPacer(),
        now: () => timestamp,
        sleep: async (ms) => {
          sleeps.push(ms);
          timestamp += ms;
        },
        onEvent,
        ...caps,
      }),
  };
}

function assertSpaced(calls: Call[]) {
  const times = calls.map((call) => call.time).sort((a, b) => a - b);
  for (let i = 1; i < times.length; i++) {
    const gap = (times[i] ?? 0) - (times[i - 1] ?? 0);
    assert.ok(gap >= 2000, "requests " + (i - 1) + " and " + i + " only " + gap + " ms apart");
  }
}

// ─── robots.txt ─────────────────────────────────────────────────────────────

test("robots.txt rules: specific group, exceptions, and anchored wildcard", () => {
  const policy = parseRobots(policyText);
  assert.equal(robotsAllows(policy, origin + "/private/customer"), false);
  assert.equal(robotsAllows(policy, origin + "/cards/internal/a"), false);
  assert.equal(robotsAllows(policy, origin + "/cards/internal/public-overview"), true);
  // The SiftResearchBot group replaces "*" entirely, so the "*" rule does not apply.
  assert.equal(robotsAllows(policy, origin + "/account/a"), true);
  const wildcard = parseRobots("User-agent: *\nDisallow: /*.pdf$");
  assert.equal(robotsAllows(wildcard, origin + "/fees.pdf"), false);
  assert.equal(robotsAllows(wildcard, origin + "/fees.pdf?lang=ar"), true);
});

test("robots.txt: another crawler's group never applies to SiftResearchBot", () => {
  // Only Googlebot is restricted; there is no "*" group, so everything is allowed for us.
  const onlyGoogle = parseRobots("User-agent: Googlebot\nDisallow: /");
  assert.equal(robotsAllows(onlyGoogle, origin + "/cards"), true);
  // "bot" and "Sift" are substrings of our name but not our product token.
  const substrings = parseRobots("User-agent: bot\nDisallow: /a\n\nUser-agent: Sift\nDisallow: /b");
  assert.equal(robotsAllows(substrings, origin + "/a"), true);
  assert.equal(robotsAllows(substrings, origin + "/b"), true);
  // A versioned token and a different case still name us.
  const versioned = parseRobots("User-agent: siftresearchbot/9.9\nDisallow: /c\n");
  assert.equal(robotsAllows(versioned, origin + "/c/1"), false);
  // No group names us: the "*" group applies, and only it.
  const fallback = parseRobots(
    "User-agent: Googlebot\nDisallow: /g\n\nUser-agent: Sift\nDisallow: /s\n\nUser-agent: *\nDisallow: /all",
  );
  assert.equal(robotsAllows(fallback, origin + "/all/x"), false);
  assert.equal(robotsAllows(fallback, origin + "/g"), true);
  assert.equal(robotsAllows(fallback, origin + "/s"), true);
});

test("robots.txt: groups for the same agent combine; several agents can share a group", () => {
  const policy = parseRobots(
    [
      "User-agent: Googlebot",
      "User-agent: SiftResearchBot",
      "Disallow: /one",
      "",
      "User-agent: *",
      "Disallow: /",
      "",
      "User-agent: SiftResearchBot",
      "Disallow: /two",
    ].join("\r\n"),
  );
  assert.equal(robotsAllows(policy, origin + "/one"), false);
  assert.equal(robotsAllows(policy, origin + "/two"), false);
  assert.equal(robotsAllows(policy, origin + "/three"), true);
});

test("robots.txt: longest match wins, Allow wins a tie, wildcards and empty Disallow", () => {
  const policy = parseRobots(
    [
      "Disallow: /ignored-before-any-group",
      "User-agent: *",
      "Disallow: /cards/",
      "Allow: /cards/*/details",
      "Disallow: /cards/secret/details",
      "Allow: /tie",
      "Disallow: /tie",
      "Disallow: /search?q=",
    ].join("\n"),
  );
  assert.equal(robotsAllows(policy, origin + "/ignored-before-any-group"), true);
  assert.equal(robotsAllows(policy, origin + "/cards/gold"), false);
  assert.equal(robotsAllows(policy, origin + "/cards/gold/details"), true);
  assert.equal(robotsAllows(policy, origin + "/cards/secret/details"), false);
  assert.equal(robotsAllows(policy, origin + "/tie"), true);
  assert.equal(robotsAllows(policy, origin + "/search?q=visa"), false);
  assert.equal(robotsAllows(policy, origin + "/search"), true);
  const empty = parseRobots("User-agent: *\nDisallow:\n");
  assert.equal(robotsAllows(empty, origin + "/anything"), true);
  // A byte-order mark does not hide the first User-agent line.
  const bom = parseRobots("﻿User-agent: *\nDisallow: /x");
  assert.equal(robotsAllows(bom, origin + "/x"), false);
});

test("robots.txt: non-ASCII and regex characters in a rule are matched literally", () => {
  const policy = parseRobots("User-agent: *\nDisallow: /بطاقات\nDisallow: /a{2}\nDisallow: /😀");
  assert.equal(robotsAllows(policy, origin + "/بطاقات/ذهبية"), false);
  assert.equal(robotsAllows(policy, origin + "/a{2}"), false);
  assert.equal(robotsAllows(policy, origin + "/aa"), true);
  assert.equal(robotsAllows(policy, origin + "/😀/x"), false);
  // A rule written with lower-case escapes matches the same octets.
  const escaped = parseRobots("User-agent: *\nDisallow: /%d8%a8");
  assert.equal(robotsAllows(escaped, origin + "/ب"), false);
});

// ─── Crawling ───────────────────────────────────────────────────────────────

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
  const live: CrawlEvent[] = [];
  const result = await demo.run((event) => live.push(event));
  assert.equal(result.status, "completed");
  assert.deepEqual(
    result.pages.map((page) => page.url),
    [origin + "/", origin + "/cards/gold"],
  );
  assert.equal(result.sitemaps.length, 1);
  // The disallowed path is never requested, and the exclusion is logged with its reason.
  assert.equal(
    demo.calls.some((call) => call.url.includes("/private/")),
    false,
  );
  const exclusion = result.events.find((event) => event.type === "excluded");
  assert.deepEqual(exclusion, {
    type: "excluded",
    url: origin + "/private/data",
    detail: "robots.txt disallowed",
    linked: true,
  });
  assert.deepEqual(live, result.events);
  // Every request, robots.txt and sitemap included, carries the identifying User-Agent.
  assert.ok(demo.calls.length >= 4);
  assert.ok(demo.calls.every((call) => call.ua === CRAWLER_USER_AGENT));
  assert.match(CRAWLER_USER_AGENT, /^SiftResearchBot\/[\d.]+ \(\+https:\/\/\S+\)$/);
  assertSpaced(demo.calls);
});

test("two concurrent crawls of the same host share the two-second spacing", async () => {
  let timestamp = 0;
  const calls: Call[] = [];
  const pages: Record<string, Reply> = {
    [origin + "/robots.txt"]: { body: "" },
    [origin + "/a"]: { body: '<a href="/a1">1</a><a href="/a2">2</a>' },
    [origin + "/b"]: { body: '<a href="/b1">1</a><a href="/b2">2</a>' },
    [origin + "/a1"]: { body: "" },
    [origin + "/a2"]: { body: "" },
    [origin + "/b1"]: { body: "" },
    [origin + "/b2"]: { body: "" },
  };
  const fetcher = mock(pages, calls, () => timestamp);
  const pacer = new HostPacer();
  // The clock moves only after already-queued work has run, as a real timer would.
  const sleep = (ms: number) =>
    new Promise<void>((resolve) =>
      setImmediate(() => {
        timestamp += ms;
        resolve();
      }),
    );
  const run = (entry: string) =>
    crawlBank({ entryUrls: [origin + entry], fetcher, pacer, now: () => timestamp, sleep });
  const [a, b] = await Promise.all([run("/a"), run("/b")]);
  assert.equal(a.pages.length, 3);
  assert.equal(b.pages.length, 3);
  assertSpaced(calls);
  // Without a shared pacer the same two runs would overlap; prove the test can tell.
  calls.length = 0;
  timestamp = 0;
  await Promise.all([
    crawlBank({
      entryUrls: [origin + "/a"],
      fetcher,
      pacer: new HostPacer(),
      now: () => timestamp,
      sleep,
    }),
    crawlBank({
      entryUrls: [origin + "/b"],
      fetcher,
      pacer: new HostPacer(),
      now: () => timestamp,
      sleep,
    }),
  ]);
  assert.throws(() => assertSpaced(calls));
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

test("missing advertised sitemaps and terminal server responses are reported", async () => {
  const sitemap = `${origin}/cards.xml`;
  const advertised = `User-agent: *\nSitemap: ${sitemap}`;
  const missing = await fixture({ [`${origin}/`]: { body: "<p>Bank</p>" } }, {}, advertised).run();
  assert.deepEqual(
    missing.events.filter((event) => event.type === "error"),
    [{ type: "error", url: sitemap, detail: "Sitemap HTTP 404" }],
  );
  const unavailable = await fixture(
    {
      [`${origin}/`]: { body: "<p>Bank</p>" },
      [`${origin}/sitemap.xml`]: { status: 503 },
    },
    {},
    "User-agent: *",
  ).run();
  assert.ok(
    unavailable.events.some(
      (event) => event.type === "error" && event.detail === "Sitemap HTTP 503",
    ),
  );
});

test("depth cap: pages to depth 3 are fetched, then the run stops and records the cap", async () => {
  const chain: Record<string, Reply> = {};
  for (let i = 0; i < 6; i++) {
    chain[origin + (i === 0 ? "/" : "/" + i)] = { body: '<a href="/' + (i + 1) + '">Next</a>' };
  }
  const demo = fixture(chain);
  const result = await demo.run();
  assert.equal(result.status, "completed");
  assert.equal(result.depthCapHit, true);
  assert.equal(result.pageCapHit, false);
  assert.deepEqual(
    result.pages.map((page) => page.depth),
    [0, 1, 2, 3],
  );
  assert.ok(!demo.calls.some((call) => call.url === origin + "/4"));
  assert.ok(
    result.events.some(
      (event) => event.type === "cap" && /depth 3/.test(event.detail) && event.url.endsWith("/4"),
    ),
  );
});

test("depth cap is not reported when the deepest pages link only to pages already seen", async () => {
  const result = await fixture({
    [origin + "/"]: { body: '<a href="/1">1</a>' },
    [origin + "/1"]: { body: '<a href="/2">2</a>' },
    [origin + "/2"]: { body: '<a href="/3">3</a>' },
    [origin + "/3"]: { body: '<a href="/">home</a><a href="/2">back</a>' },
  }).run();
  assert.equal(result.pages.length, 4);
  assert.equal(result.depthCapHit, false);
});

test("page cap: a wide site stops cleanly at 200 pages and records the cap", async () => {
  const links = Array.from({ length: 300 }, (_, i) => '<a href="/p' + i + '">' + i + "</a>");
  const site: Record<string, Reply> = { [origin + "/"]: { body: links.join("") } };
  for (let i = 0; i < 300; i++) site[origin + "/p" + i] = { body: "page " + i };
  const demo = fixture(site);
  const result = await demo.run();
  assert.equal(MAX_PAGES_PER_RUN, 200);
  assert.equal(result.status, "completed");
  assert.equal(result.pageCapHit, true);
  assert.equal(result.pages.length, 200);
  const pageCalls = demo.calls.filter((call) => /\/(p\d+)?$/.test(call.url));
  assert.equal(pageCalls.length, 200);
  const cap = result.events.filter((event) => event.type === "cap");
  assert.equal(cap.length, 1);
  assert.match(cap[0]?.detail ?? "", /Maximum 200 pages/);
  // A caller cannot raise the cap above 200.
  const raised = await fixture(site, { maxPages: 1000 }).run();
  assert.equal(raised.pages.length, 200);
  // A smaller configured cap is honoured the same way.
  const small = await fixture(site, { maxPages: 2 }).run();
  assert.equal(small.pageCapHit, true);
  assert.equal(small.pages.length, 2);
});

test("a timed-out request is retried twice with backoff, then recorded; the run goes on", async () => {
  let timestamp = 0;
  const calls: Call[] = [];
  const sleeps: number[] = [];
  const baseline = mock(
    {
      [origin + "/robots.txt"]: { body: "" },
      [origin + "/"]: { body: '<a href="/slow">Slow</a><a href="/good">Good</a>' },
      [origin + "/good"]: { body: "OK" },
    },
    calls,
    () => timestamp,
  );
  // /slow never answers and ignores the abort signal: only the crawler's own timeout ends it.
  const fetcher: Fetcher = (url, options) => {
    if (url.endsWith("/slow")) {
      calls.push({ url, time: timestamp, ua: options.headers["User-Agent"] ?? "" });
      return new Promise(() => undefined);
    }
    return baseline(url, options);
  };
  const result = await crawlBank({
    entryUrls: [origin + "/"],
    fetcher,
    pacer: new HostPacer(),
    timeoutMs: 20,
    now: () => timestamp,
    sleep: async (ms) => {
      sleeps.push(ms);
      timestamp += ms;
    },
  });
  // One attempt plus at most two retries.
  assert.equal(calls.filter((call) => call.url.endsWith("/slow")).length, 3);
  const slowEvents = result.events.filter((event) => event.url.endsWith("/slow"));
  assert.deepEqual(
    slowEvents.map((event) => event.type),
    ["retry", "retry", "error"],
  );
  assert.match(slowEvents[0]?.detail ?? "", /Timed out after 20 ms; retry 1\/2 in 2000 ms/);
  assert.match(slowEvents[1]?.detail ?? "", /retry 2\/2 in 4000 ms/);
  assert.match(slowEvents[2]?.detail ?? "", /Failed after 3 attempts: Timed out/);
  // Exponential backoff between attempts.
  assert.ok(sleeps.includes(2000) && sleeps.includes(4000));
  // The error did not abort the run.
  assert.equal(result.status, "completed");
  assert.ok(result.pages.some((page) => page.url.endsWith("/good")));
});

test("a body that never finishes also times out; a 503 recovers on retry", async () => {
  let timestamp = 0;
  let flaky = 0;
  const calls: string[] = [];
  const reply = (status: number, text: () => Promise<string>) => ({
    status,
    headers: { get: () => null },
    text,
  });
  const fetcher: Fetcher = async (url) => {
    calls.push(url);
    if (url.endsWith("/robots.txt")) return reply(200, async () => "");
    if (url.endsWith("/stall")) return reply(200, () => new Promise(() => undefined));
    if (url.endsWith("/flaky")) {
      flaky++;
      return flaky < 3 ? reply(503, async () => "") : reply(200, async () => "finally");
    }
    if (url === origin + "/")
      return reply(200, async () => '<a href="/stall">S</a><a href="/flaky">F</a>');
    return reply(404, async () => "");
  };
  const result = await crawlBank({
    entryUrls: [origin + "/"],
    fetcher,
    pacer: new HostPacer(),
    timeoutMs: 20,
    now: () => timestamp,
    sleep: async (ms) => {
      timestamp += ms;
    },
  });
  assert.equal(calls.filter((url) => url.endsWith("/stall")).length, 3);
  assert.ok(result.events.some((event) => event.type === "error" && event.url.endsWith("/stall")));
  assert.equal(flaky, 3);
  assert.equal(result.pages.find((page) => page.url.endsWith("/flaky"))?.html, "finally");
});

test("a server error on every attempt is recorded after three attempts", async () => {
  const demo = fixture({
    [origin + "/"]: { body: '<a href="/down">Down</a>' },
    [origin + "/down"]: { status: 500 },
  });
  const result = await demo.run();
  assert.equal(demo.calls.filter((call) => call.url.endsWith("/down")).length, 3);
  assert.ok(result.events.some((event) => event.type === "error" && event.detail === "HTTP 500"));
});

test("redirects never escape the host or enter robots-excluded paths", async () => {
  const demo = fixture({
    [origin + "/"]: {
      body: '<a href="/blocked">B</a><a href="/external">E</a><a href="/plain">P</a>',
    },
    [origin + "/blocked"]: { status: 302, location: "/private/customer" },
    [origin + "/external"]: { status: 302, location: "https://evil.example.test/cards" },
    [origin + "/plain"]: { status: 301, location: "http://bank.example.test/plain" },
  });
  const result = await demo.run();
  assert.equal(result.pages.length, 1);
  assert.ok(!demo.calls.some((call) => call.url.includes("/private/customer")));
  assert.ok(!demo.calls.some((call) => call.url.includes("evil.example.test")));
  assert.ok(!demo.calls.some((call) => call.url.startsWith("http:")));
  assert.equal(result.events.filter((event) => event.type === "excluded").length, 3);
});

test("safe canonical URLs preserve meaningful queries and reject IPs/credentials", () => {
  assert.equal(
    canonicalUrl(origin + "/cards?utm_source=mail&lang=ar#top"),
    origin + "/cards?lang=ar",
  );
  // Order is kept: robots.txt rules match the URL as requested.
  assert.equal(canonicalUrl(origin + "/search?q=visa&lang=ar"), origin + "/search?q=visa&lang=ar");
  assert.equal(canonicalUrl("HTTPS://Bank.Example.Test:443/a"), origin + "/a");
  assert.equal(canonicalUrl("http://bank.example.test"), null);
  assert.equal(canonicalUrl("https://127.0.0.1/"), null);
  assert.equal(canonicalUrl("https://[::1]/"), null);
  assert.equal(canonicalUrl("https://bank.example.test:8443/"), null);
  assert.equal(canonicalUrl("https://x:y@bank.example.test/"), null);
  assert.equal(canonicalUrl("javascript:alert(1)"), null);
  assert.deepEqual(
    extractLinks('<a href="/cards?lang=ar&amp;utm_medium=x">Gold</a>', origin + "/"),
    [{ url: origin + "/cards?lang=ar", text: "Gold" }],
  );
});

test("a query-specific robots rule still matches when other parameters follow", async () => {
  const demo = fixture(
    { [origin + "/"]: { body: '<a href="/search?q=visa&amp;lang=ar">S</a>' } },
    {},
    "User-agent: *\nDisallow: /search?q=",
  );
  await demo.run();
  assert.ok(!demo.calls.some((call) => call.url.includes("/search")));
});
