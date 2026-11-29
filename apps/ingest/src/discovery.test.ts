import assert from "node:assert/strict";
import test from "node:test";
import { discoverCardPages, sitemapLocations } from "./discovery.js";
import { parseRobots } from "./robots.js";
import type { CrawlResult } from "./polite-crawler.js";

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

test("extract sitemap URL entries, including XML namespaces and entities", () => {
  const xml =
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
    "<url><loc>https://bank.example.test/cards/gold?lang=en&amp;site=1</loc></url></urlset>";
  assert.deepEqual(sitemapLocations(xml), [url("/cards/gold") + "?lang=en&site=1"]);
});

test("sitemap candidates are first; no disallowed or external URLs are accepted", async () => {
  const input = crawl();
  input.sitemaps.push({
    url: url("/sitemap.xml"),
    xml:
      "<urlset><url><loc>" +
      url("/cards/gold") +
      "</loc></url><url><loc>" +
      url("/private/cards/secret") +
      "</loc></url><url><loc>https://evil.example.test/cards/fake</loc></url></urlset>",
  });
  const result = await discoverCardPages(input, { hostname: host });
  assert.deepEqual(
    result.candidates.map((item) => item.url),
    [url("/cards/gold")],
  );
  assert.equal(result.decisions[0]?.stage, "sitemap");
});

test("when sitemap is unavailable, heuristics inspect URLs and Arabic link text", async () => {
  const input = crawl();
  input.pages.push({
    url: url("/"),
    html: "",
    depth: 0,
    links: [
      { url: url("/cards/gold"), text: "Details" },
      { url: url("/offer/premium"), text: "بطاقة ائتمان" },
    ],
  });
  const result = await discoverCardPages(input, { hostname: host });
  assert.equal(result.candidates.length, 2);
  assert.ok(result.candidates.every((item) => item.stage === "heuristic"));
});

test("AI classifier records accepted/rejected decisions with stage and reasoning", async () => {
  const input = crawl();
  input.pages.push({
    url: url("/"),
    html: "",
    depth: 0,
    links: [
      { url: url("/offer/special"), text: "Discover our offer" },
      { url: url("/offer/other"), text: "More information" },
    ],
  });
  const classified = await discoverCardPages(input, {
    hostname: host,
    classifier: async ({ url: link }) => ({
      isCardPage: link.endsWith("/special"),
      reason: link.endsWith("/special") ? "Card offer" : "Not a credit card",
      confidence: 0.9,
    }),
  });
  assert.equal(classified.candidates.length, 1);
  assert.equal(classified.decisions.length, 2);
  assert.ok(classified.decisions.every((item) => item.stage === "ai"));
  assert.ok(classified.decisions.some((item) => item.decision === "rejected"));
  assert.equal(classified.classifierPending, false);
});

test("no AI key or provider means a pending audit record, not a false positive", async () => {
  const input = crawl();
  input.pages.push({
    url: url("/"),
    html: "",
    depth: 0,
    links: [{ url: url("/offer/special"), text: "Learn more" }],
  });
  const result = await discoverCardPages(input, { hostname: host });
  assert.equal(result.candidates.length, 0);
  assert.equal(result.classifierPending, true);
  assert.equal(result.decisions[0]?.stage, "ai");
  assert.equal(result.decisions[0]?.decision, "pending");
});

test("provider failures are recorded without aborting the discovery run", async () => {
  const input = crawl();
  input.pages.push({
    url: url("/"),
    html: "",
    depth: 0,
    links: [{ url: url("/offer/special"), text: "Learn more" }],
  });
  const result = await discoverCardPages(input, {
    hostname: host,
    classifier: async () => {
      throw new Error("Provider unavailable");
    },
  });
  assert.equal(result.classifierPending, true);
  assert.equal(result.candidates.length, 0);
  assert.match((result.decisions[0]?.reason ?? ""), /Provider unavailable/);
});
