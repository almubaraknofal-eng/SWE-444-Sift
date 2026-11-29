import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import {
  deterministicCardPageClassifier,
  discoverCardPages,
  type CardPageClassifier,
  type ClassifierInput,
} from "./discovery.js";
import { HostPacer, crawlBank, type CrawlResult, type Fetcher } from "./polite-crawler.js";
import { parseRobots } from "./robots.js";
import { sitemapIndexLocations, sitemapKind, sitemapLocations } from "./sitemap.js";

const host = "bank.example.test";
const url = (path: string) => "https://" + host + path;

function crawl(): CrawlResult {
  return {
    status: "completed",
    pages: [],
    sitemaps: [],
    events: [],
    robots: parseRobots("User-agent: *\nDisallow: /private/"),
    pageCapHit: false,
    depthCapHit: false,
  };
}

function withLinks(links: Array<{ url: string; text: string }>, html = ""): CrawlResult {
  const input = crawl();
  input.pages.push({ url: url("/"), html, depth: 0, links });
  return input;
}

/** A classifier stub that records what it was asked. */
function stub(decide: (input: ClassifierInput) => "card" | "not_card" | "unsure") {
  const asked: ClassifierInput[] = [];
  const classifier: CardPageClassifier = {
    id: "test-stub",
    classify: async (input) => {
      asked.push(input);
      const verdict = decide(input);
      return { verdict, confidence: 0.9, reason: "stub says " + verdict };
    },
  };
  return { classifier, asked };
}

// ─── Sitemap parsing ────────────────────────────────────────────────────────

test("sitemap parsing: namespaces, entities, CDATA, comments", () => {
  const xml =
    '<?xml version="1.0"?><!-- <url><loc>https://bank.example.test/commented</loc></url> -->' +
    '<ns:urlset xmlns:ns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
    "<ns:url><ns:loc>https://bank.example.test/cards/gold?lang=en&amp;site=1</ns:loc></ns:url>" +
    "<ns:url><ns:loc><![CDATA[https://bank.example.test/cards/a&b]]></ns:loc></ns:url>" +
    "<ns:url><ns:loc> https://bank.example.test/&#1576; </ns:loc></ns:url></ns:urlset>";
  assert.equal(sitemapKind(xml), "urlset");
  assert.deepEqual(sitemapLocations(xml), [
    url("/cards/gold") + "?lang=en&site=1",
    url("/cards/a&b"),
    url("/ب"),
  ]);
  assert.deepEqual(sitemapIndexLocations(xml), []);
});

test("sitemap parsing: an index lists child sitemaps; malformed XML yields what is complete", () => {
  const index =
    "<sitemapindex><sitemap><loc>https://bank.example.test/s1.xml</loc></sitemap>" +
    "<sitemap><loc>https://bank.example.test/s2.xml.gz</loc></sitemap></sitemapindex>";
  assert.equal(sitemapKind(index), "sitemapindex");
  assert.deepEqual(sitemapIndexLocations(index), [url("/s1.xml"), url("/s2.xml.gz")]);
  assert.deepEqual(sitemapLocations(index), []);
  // Truncated mid-entry: the complete entry survives, nothing throws.
  const truncated = "<urlset><url><loc>" + url("/cards/a") + "</loc></url><url><loc>https://ba";
  assert.deepEqual(sitemapLocations(truncated), [url("/cards/a")]);
  // Not a sitemap at all (an HTML soft-404, garbage, an entity bomb): nothing.
  assert.equal(sitemapKind("<html><body>Not found</body></html>"), null);
  assert.deepEqual(sitemapLocations("\u0000\u0001garbage<<<>>>"), []);
  const bomb =
    '<!DOCTYPE x [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;">]><urlset><url><loc>&b;</loc></url></urlset>';
  assert.deepEqual(sitemapLocations(bomb), ["&b;"]);
});

// ─── Crawler sitemap fetching ───────────────────────────────────────────────

test("the crawler expands a sitemap index and reads gzip child sitemaps", async () => {
  let timestamp = 0;
  const calls: string[] = [];
  const bytes = (body: string | Buffer, status = 200) => ({
    status,
    headers: { get: () => null },
    text: async () => body.toString(),
    arrayBuffer: async () => {
      const buffer = Buffer.from(body);
      return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    },
  });
  const files: Record<string, string | Buffer> = {
    [url("/robots.txt")]: "User-agent: *\nDisallow: /private/\nSitemap: " + url("/index.xml"),
    [url("/index.xml")]:
      "<sitemapindex>" +
      ["/plain.xml", "/zipped.xml.gz", "/private/s.xml", "https://evil.example.test/s.xml"]
        .map(
          (path) =>
            "<sitemap><loc>" + (path.startsWith("/") ? url(path) : path) + "</loc></sitemap>",
        )
        .join("") +
      "</sitemapindex>",
    [url("/plain.xml")]: "<urlset><url><loc>" + url("/cards/gold") + "</loc></url></urlset>",
    [url("/zipped.xml.gz")]: gzipSync(
      "<urlset><url><loc>" + url("/credit-cards/platinum") + "</loc></url></urlset>",
    ),
    [url("/sitemap.xml")]: "<html>soft 404</html>",
    [url("/")]: "<p>home</p>",
  };
  const fetcher: Fetcher = async (target) => {
    calls.push(target);
    const body = files[target];
    return body === undefined ? bytes("", 404) : bytes(body);
  };
  const result = await crawlBank({
    entryUrls: [url("/")],
    fetcher,
    pacer: new HostPacer(),
    now: () => timestamp,
    sleep: async (ms) => {
      timestamp += ms;
    },
  });
  assert.deepEqual(
    result.sitemaps.map((sitemap) => sitemap.url),
    [url("/index.xml"), url("/plain.xml"), url("/zipped.xml.gz")],
  );
  assert.ok(!calls.some((target) => target.includes("/private/") || target.includes("evil")));
  assert.ok(
    result.events.some((event) => event.type === "error" && /Unusable sitemap/.test(event.detail)),
  );
  const discovery = await discoverCardPages(result, { hostname: host });
  assert.deepEqual(
    discovery.candidates.map((item) => [item.stage, item.url]),
    [
      ["sitemap", url("/cards/gold")],
      ["sitemap", url("/credit-cards/platinum")],
    ],
  );
  assert.equal(discovery.candidates[1]?.foundOn, url("/zipped.xml.gz"));
});

// ─── Discovery stages ───────────────────────────────────────────────────────

test("sitemap first: candidates come from the sitemap; disallowed or external URLs are dropped", async () => {
  const input = withLinks([{ url: url("/cards/gold"), text: "Gold card" }]);
  input.sitemaps.push({
    url: url("/sitemap.xml"),
    xml:
      "<urlset><url><loc>" +
      url("/cards/gold") +
      "</loc></url><url><loc>" +
      url("/private/cards/secret") +
      "</loc></url><url><loc>https://evil.example.test/cards/fake</loc></url><url><loc>" +
      url("/news/2026") +
      "</loc></url></urlset>",
  });
  const result = await discoverCardPages(input, { hostname: host });
  assert.equal(result.sitemapUsable, true);
  assert.deepEqual(
    result.decisions.map((item) => [item.stage, item.decision, item.url]),
    [["sitemap", "candidate", url("/cards/gold")]],
  );
  assert.equal(result.decisions[0]?.foundOn, url("/sitemap.xml"));
});

test("no usable sitemap: URL patterns and English/Arabic link text shortlist candidates", async () => {
  const input = withLinks([
    { url: url("/cards/gold"), text: "Details" },
    { url: url("/en/personal/cards"), text: "Overview" },
    { url: url("/offer/premium"), text: "بطاقة ائتمان" },
    { url: url("/ar/بطاقات-ائتمانية/الذهبية"), text: "التفاصيل" },
    { url: url("/products/x"), text: "Visa Platinum" },
    { url: url("/branches"), text: "Credit card branches" },
    { url: url("/news"), text: "News" },
  ]);
  // A sitemap that lists nothing on this host is not usable.
  input.sitemaps.push({
    url: url("/sitemap.xml"),
    xml: "<urlset><url><loc>https://other.example.test/cards/a</loc></url></urlset>",
  });
  const result = await discoverCardPages(input, { hostname: host });
  assert.equal(result.sitemapUsable, false);
  assert.deepEqual(
    result.candidates.map((item) => [item.stage, new URL(item.url).pathname, item.reason]),
    [
      ["heuristic", "/cards/gold", "Card-related URL pattern"],
      ["heuristic", "/en/personal/cards", "Card-related URL pattern"],
      ["heuristic", "/offer/premium", "Card-related link text"],
      [
        "heuristic",
        new URL(url("/ar/بطاقات-ائتمانية/الذهبية")).pathname,
        "Card-related URL pattern",
      ],
      ["heuristic", "/products/x", "Card-related link text"],
    ],
  );
  assert.equal(result.candidates[2]?.linkText, "بطاقة ائتمان");
  assert.equal(result.linksWithoutSignal, 2);
});

test("ambiguous links go to the classifier, which accepts or rejects each and is recorded", async () => {
  const input = withLinks([
    { url: url("/offer/special"), text: "Discover our offer" },
    { url: url("/offer/other"), text: "More information" },
    { url: url("/debit-cards/mada"), text: "Mada debit card" },
    { url: url("/about"), text: "About us" },
  ]);
  const { classifier, asked } = stub(({ url: link }) =>
    link.endsWith("/special") ? "card" : "not_card",
  );
  const result = await discoverCardPages(input, { hostname: host, classifier });
  assert.deepEqual(
    asked.map((item) => item.url),
    [url("/offer/special"), url("/offer/other"), url("/debit-cards/mada")],
  );
  assert.deepEqual(
    result.decisions.map((item) => [item.stage, item.decision, new URL(item.url).pathname]),
    [
      ["ai", "candidate", "/offer/special"],
      ["ai", "rejected", "/offer/other"],
      ["ai", "rejected", "/debit-cards/mada"],
    ],
  );
  for (const record of result.decisions) {
    assert.equal(record.classifier, "test-stub");
    assert.equal(record.confidence, 0.9);
    assert.match(record.reason, /^stub says/);
  }
  assert.equal(result.classifierPending, false);
});

test("a weak sitemap URL is classified too, with the page HTML when it was crawled", async () => {
  const input = withLinks([{ url: url("/rewards/sky"), text: "Sky miles" }]);
  input.pages.push({ url: url("/rewards/sky"), html: "<h1>Sky</h1>", depth: 1, links: [] });
  input.sitemaps.push({
    url: url("/sitemap.xml"),
    xml: "<urlset><url><loc>" + url("/rewards/sky") + "</loc></url></urlset>",
  });
  const { classifier, asked } = stub(() => "card");
  const result = await discoverCardPages(input, { hostname: host, classifier });
  assert.equal(asked.length, 1);
  assert.equal(asked[0]?.html, "<h1>Sky</h1>");
  assert.equal(asked[0]?.linkText, "Sky miles");
  assert.equal(result.decisions[0]?.foundOn, url("/sitemap.xml"));
});

test("the default deterministic classifier decides from the fetched page, else leaves it pending", async () => {
  const card =
    "<h1>Platinum</h1><p>Annual fee: SAR 500. Credit limit up to SAR 100,000. 2% cash back.</p>";
  const arabic = "<p>الرسوم السنوية 500 ريال، الحد الائتماني، الحد الأدنى للراتب 10000</p>";
  const input = withLinks([
    { url: url("/offer/a"), text: "Offer A" },
    { url: url("/offer/b"), text: "Offer B" },
    { url: url("/offer/c"), text: "Offer C" },
    { url: url("/offer/d"), text: "Offer D" },
  ]);
  input.pages.push(
    { url: url("/offer/a"), html: card, depth: 1, links: [] },
    { url: url("/offer/b"), html: arabic, depth: 1, links: [] },
    { url: url("/offer/c"), html: "<p>Win a trip</p>", depth: 1, links: [] },
  );
  const result = await discoverCardPages(input, { hostname: host });
  assert.deepEqual(
    result.decisions.map((item) => [new URL(item.url).pathname, item.decision]),
    [
      ["/offer/a", "candidate"],
      ["/offer/b", "candidate"],
      ["/offer/c", "rejected"],
      ["/offer/d", "pending"],
    ],
  );
  assert.ok(
    result.decisions.every((item) => item.classifier === deterministicCardPageClassifier.id),
  );
  assert.equal(result.classifierPending, true);
});

test("classifier failures, malformed answers and the budget leave URLs pending; the run goes on", async () => {
  const input = withLinks([
    { url: url("/offer/1"), text: "One" },
    { url: url("/offer/2"), text: "Two" },
    { url: url("/offer/3"), text: "Three" },
    { url: url("/cards/4"), text: "Four" },
  ]);
  let call = 0;
  const classifier: CardPageClassifier = {
    id: "flaky",
    classify: async () => {
      call++;
      if (call === 1) throw new Error("Provider unavailable");
      return { verdict: "card", confidence: 7, reason: "overconfident" };
    },
  };
  const result = await discoverCardPages(input, {
    hostname: host,
    classifier,
    maxClassifications: 2,
  });
  const byPath = Object.fromEntries(
    result.decisions.map((item) => [new URL(item.url).pathname, item]),
  );
  assert.equal(byPath["/cards/4"]?.decision, "candidate");
  assert.equal(byPath["/offer/1"]?.decision, "pending");
  assert.match(byPath["/offer/1"]?.reason ?? "", /Provider unavailable/);
  assert.equal(byPath["/offer/2"]?.decision, "pending");
  assert.match(byPath["/offer/2"]?.reason ?? "", /Malformed classification/);
  assert.equal(byPath["/offer/3"]?.decision, "pending");
  assert.match(byPath["/offer/3"]?.reason ?? "", /budget/);
  assert.equal(call, 2);
  assert.equal(result.classifierPending, true);
});

test("the decision trail is a plain, serialisable audit record with a stage on every URL", async () => {
  const input = withLinks([
    { url: url("/cards/gold"), text: "Gold" },
    { url: url("/offer/x"), text: "Offer" },
  ]);
  input.sitemaps.push({
    url: url("/sitemap.xml"),
    xml: "<urlset><url><loc>" + url("/credit-cards/a") + "</loc></url></urlset>",
  });
  const result = await discoverCardPages(input, { hostname: host });
  const roundTrip = JSON.parse(JSON.stringify(result.decisions)) as typeof result.decisions;
  assert.deepEqual(roundTrip, result.decisions);
  assert.deepEqual(
    result.decisions.map((item) => item.stage),
    ["sitemap", "heuristic", "ai"],
  );
  for (const record of result.decisions) {
    assert.ok(record.url && record.reason && record.foundOn);
    assert.ok(["candidate", "rejected", "pending"].includes(record.decision));
  }
  // Each URL is recorded once, so (crawl run, url) can be unique in the database.
  assert.equal(new Set(result.decisions.map((item) => item.url)).size, result.decisions.length);
});
