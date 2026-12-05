import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  CRAWLER_USER_AGENT,
  HostPacer,
  crawlBank,
  type CrawlEvent,
  type Fetcher,
} from "./polite-crawler.js";
import {
  MIN_STATIC_TEXT_CHARS,
  createPlaywrightRenderer,
  needsRendering,
  visibleText,
  type PageRenderer,
  type RenderResult,
} from "./render.js";

// dist/render.test.js → apps/ingest/fixtures/synthetic
const fixtures = resolve(dirname(fileURLToPath(import.meta.url)), "../fixtures/synthetic");
const readFixture = (name: string) => readFile(resolve(fixtures, name), "utf8");

// ─── needsRendering: static path vs browser ─────────────────────────────────

test("a page with no scripts takes the static path, however short it is", async () => {
  const decision = needsRendering(await readFixture("static.html"));
  assert.equal(decision.render, false);
  assert.match(decision.reason, /no scripts/);
});

test("a page whose cards load client-side is sent to the browser", async () => {
  const decision = needsRendering(await readFixture("client-rendered.html"));
  assert.equal(decision.render, true);
  assert.match(decision.reason, /loading/);
});

test("a long server-rendered page with scripts still takes the static path", () => {
  const prose = "Annual fee 500 SAR, cashback 1.5% on all purchases. ".repeat(20);
  const html = `<html><body><main>${prose}</main><script src="/analytics.js"></script></body></html>`;
  assert.ok(visibleText(html).length >= MIN_STATIC_TEXT_CHARS);
  assert.equal(needsRendering(html).render, false);
});

test("an empty single-page-app mount point is a shell", () => {
  const html = `<html><body><div id="root"></div><script src="/app.js"></script></body></html>`;
  assert.deepEqual(needsRendering(html), { render: true, reason: "empty app mount point" });
});

test("Arabic loading and enable-JavaScript placeholders are recognised", () => {
  const long = "نص ".repeat(300);
  for (const placeholder of ["جاري التحميل...", "يرجى تفعيل الجافا سكربت"]) {
    const html = `<html><body><p>${placeholder}</p><p>${long}</p><script>1</script></body></html>`;
    assert.equal(needsRendering(html).render, true, placeholder);
  }
  const noscript = `<body><noscript>Please enable JavaScript to view this site.</noscript><p>${"x ".repeat(400)}</p><script>1</script></body>`;
  assert.equal(needsRendering(noscript).render, true);
});

test("script and style text never counts as visible text", () => {
  const html = `<body><script>var html = "${"<p>card</p>".repeat(100)}";</script><style>p{}</style><p>Hi</p></body>`;
  assert.equal(visibleText(html), "Hi");
});

// ─── crawlBank with a renderer ──────────────────────────────────────────────

const origin = "https://bank.example.test";
const shell = `<html><body><main id="cards">Loading products...</main><script src="/app.js"></script></body></html>`;
const staticPage = `<html><body><a href="/cards/plain">Plain card</a></body></html>`;

function fetcherFor(pages: Record<string, string>, calls: string[]): Fetcher {
  return async (url) => {
    calls.push(url);
    const body = pages[url];
    return {
      status: body === undefined ? 404 : 200,
      headers: { get: () => null },
      text: async () => body ?? "",
    };
  };
}

function fakeRenderer(
  results: Record<string, RenderResult | Error>,
  calls: string[],
): PageRenderer {
  return {
    id: "fake",
    async render(url, { gate } = {}) {
      calls.push(url);
      // Like the browser: the page load itself goes through the crawler's gate.
      if (gate && !(await gate(url))) throw new Error("page load blocked");
      const result = results[url];
      if (!result) throw new Error("unexpected render of " + url);
      if (result instanceof Error) throw result;
      return result;
    },
    async close() {},
  };
}

function crawl(pages: Record<string, string>, renderer: PageRenderer, fetched: string[]) {
  let clock = 0;
  const events: CrawlEvent[] = [];
  const sleeps: number[] = [];
  return {
    events,
    sleeps,
    result: crawlBank({
      entryUrls: [origin + "/"],
      fetcher: fetcherFor(
        { [origin + "/robots.txt"]: "User-agent: *\nAllow: /", ...pages },
        fetched,
      ),
      pacer: new HostPacer(),
      now: () => clock,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
      renderer,
      onEvent: (event) => events.push(event),
    }),
  };
}

test("only the shell page is rendered, and links come from the rendered DOM", async () => {
  const fetched: string[] = [];
  const rendered: string[] = [];
  const renderedHtml = `<html><body><main id="cards"><article data-card="true"><a href="/cards/gold">Gold card</a></article></main></body></html>`;
  const run = crawl(
    {
      [origin + "/"]: shell,
      [origin + "/cards/gold"]: staticPage,
      [origin + "/cards/plain"]: "<p>x</p>",
    },
    fakeRenderer(
      { [origin + "/"]: { url: origin + "/", html: renderedHtml, settled: true, durationMs: 420 } },
      rendered,
    ),
    fetched,
  );
  const result = await run.result;

  assert.deepEqual(rendered, [origin + "/"], "the static pages never reached the browser");
  const home = result.pages.find((page) => page.url === origin + "/");
  assert.ok(home?.html.includes('data-card="true"'), "the rendered DOM replaced the shell");
  assert.deepEqual(home?.rendered, {
    settled: true,
    durationMs: 420,
    reason: "loading or enable-JavaScript placeholder",
  });
  assert.ok(
    fetched.includes(origin + "/cards/gold"),
    "a link that exists only after rendering is followed",
  );
  assert.equal(
    result.pages.find((page) => page.url === origin + "/cards/gold")?.rendered,
    undefined,
  );
  assert.ok(run.events.some((e) => e.type === "rendered" && e.url === origin + "/"));
});

test("the browser's page load waits for the host's turn like any other request", async () => {
  const run = crawl(
    { [origin + "/"]: shell },
    fakeRenderer(
      { [origin + "/"]: { url: origin + "/", html: "<p>done</p>", settled: true, durationMs: 1 } },
      [],
    ),
    [],
  );
  await run.result;
  // robots.txt, /sitemap.xml, the page, then the render: three 2 s gaps after the first request.
  assert.deepEqual(run.sleeps, [2000, 2000, 2000]);
});

test("every browser request passes the host check, robots.txt and the spacing", async () => {
  let clock = 0;
  const sleeps: number[] = [];
  const events: CrawlEvent[] = [];
  const answers: Record<string, boolean> = {};
  const renderer: PageRenderer = {
    id: "gate-probe",
    async render(url, { gate } = {}) {
      for (const sub of [
        url,
        origin + "/static/app.js",
        origin + "/private/api.json",
        "https://cdn.example.org/lib.js",
        "http://bank.example.test/insecure.js",
      ]) {
        answers[sub] = (await gate?.(sub)) ?? true;
      }
      return { url, html: "<p>done</p>", settled: true, durationMs: 3 };
    },
    async close() {},
  };
  await crawlBank({
    entryUrls: [origin + "/"],
    fetcher: fetcherFor(
      { [origin + "/robots.txt"]: "User-agent: *\nDisallow: /private/", [origin + "/"]: shell },
      [],
    ),
    pacer: new HostPacer(),
    now: () => clock,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    renderer,
    onEvent: (event) => events.push(event),
  });
  assert.deepEqual(answers, {
    [origin + "/"]: true,
    [origin + "/static/app.js"]: true,
    [origin + "/private/api.json"]: false,
    "https://cdn.example.org/lib.js": false,
    "http://bank.example.test/insecure.js": false,
  });
  // robots, sitemap, page, then the two allowed browser requests: each after a 2 s gap.
  assert.deepEqual(sleeps, [2000, 2000, 2000, 2000]);
  assert.ok(
    events.some((e) => e.type === "rendered" && /blocked 3 off-host or disallowed/.test(e.detail)),
  );
});

test("a render that times out keeps what rendered and records the timeout", async () => {
  const partial = `<html><body><article data-card="true">Example Rewards Card</article></body></html>`;
  const run = crawl(
    { [origin + "/"]: shell },
    fakeRenderer(
      { [origin + "/"]: { url: origin + "/", html: partial, settled: false, durationMs: 15000 } },
      [],
    ),
    [],
  );
  const result = await run.result;
  assert.equal(result.pages[0]?.html, partial);
  assert.equal(result.pages[0]?.rendered?.settled, false);
  const timeout = run.events.find((e) => e.type === "render_timeout");
  assert.match(timeout?.detail ?? "", /timed out after 15000 ms; captured the DOM rendered so far/);
});

test("a browser failure keeps the static HTML and is recorded as an error", async () => {
  const run = crawl(
    { [origin + "/"]: shell },
    fakeRenderer({ [origin + "/"]: new Error("Target crashed") }, []),
    [],
  );
  const result = await run.result;
  assert.equal(result.pages[0]?.html, shell);
  assert.equal(result.pages[0]?.rendered, undefined);
  assert.ok(
    run.events.some((e) => e.type === "error" && /Render failed.*Target crashed/.test(e.detail)),
  );
});

test("a rendered page that navigates to another host is not used", async () => {
  const run = crawl(
    { [origin + "/"]: shell },
    fakeRenderer(
      {
        [origin + "/"]: {
          url: "https://tracker.example.org/landing",
          html: '<a href="https://tracker.example.org/x">x</a>',
          settled: true,
          durationMs: 5,
        },
      },
      [],
    ),
    [],
  );
  const result = await run.result;
  assert.equal(result.pages[0]?.html, shell);
  assert.ok(run.events.some((e) => e.type === "excluded" && /navigated off/.test(e.detail)));
});

test("a shutdown stops the crawl before its next request", async () => {
  const controller = new AbortController();
  const calls: string[] = [];
  const fetcher: Fetcher = async (url) => {
    calls.push(url);
    controller.abort(new Error("Worker is shutting down"));
    return { status: 404, headers: { get: () => null }, text: async () => "" };
  };
  await assert.rejects(
    crawlBank({
      entryUrls: [origin + "/"],
      fetcher,
      pacer: new HostPacer(0),
      signal: controller.signal,
    }),
    /shutting down/,
  );
  assert.deepEqual(calls, [origin + "/robots.txt"]);
});

// ─── The real browser, against the synthetic fixtures on 127.0.0.1 ──────────

async function serveFixtures(): Promise<{ server: Server; root: string }> {
  const files: Record<string, string> = {
    "/static": "static.html",
    "/rendered": "client-rendered.html",
    "/never-idle": "never-idle.html",
  };
  const server = createServer(async (request, response) => {
    if (request.url === "/ping") return void response.writeHead(204).end();
    const name = files[request.url ?? ""];
    if (!name) return void response.writeHead(404).end();
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(await readFixture(name));
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return { server, root: `http://127.0.0.1:${address.port}` };
}

/** Chromium is in the worker image and on developer machines, not on the plain CI runner. */
async function withBrowser(
  t: test.TestContext,
  timeoutMs: number,
  body: (renderer: PageRenderer, root: string) => Promise<void>,
) {
  const renderer = createPlaywrightRenderer({ userAgent: CRAWLER_USER_AGENT, timeoutMs });
  const { server, root } = await serveFixtures();
  try {
    await body(renderer, root);
  } catch (error) {
    if (
      error instanceof Error &&
      /Executable doesn't exist|playwright install/i.test(error.message)
    ) {
      t.skip("Chromium is not installed here (it is in the worker image)");
      return;
    }
    throw error;
  } finally {
    await renderer.close();
    await new Promise((ok) => server.close(ok));
  }
}

test("Chromium captures client-rendered cards after the page settles", async (t) => {
  await withBrowser(t, 10_000, async (renderer, root) => {
    const result = await renderer.render(root + "/rendered");
    assert.equal(result.settled, true);
    assert.match(result.html, /<article data-card="true">Example Visa Gold<\/article>/);
    assert.doesNotMatch(visibleText(result.html), /Loading products/);
  });
});

test("Chromium captures a page that never settles when the timeout elapses", async (t) => {
  await withBrowser(t, 1_500, async (renderer, root) => {
    const result = await renderer.render(root + "/never-idle");
    assert.equal(result.settled, false, "the page polls forever, so it never goes idle");
    assert.match(result.html, /Example Rewards Card/);
    assert.ok(result.durationMs >= 1_400 && result.durationMs < 5_000, String(result.durationMs));
  });
});
