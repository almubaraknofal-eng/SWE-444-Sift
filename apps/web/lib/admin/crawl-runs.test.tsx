import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import CrawlRunsPage from "@/app/[locale]/admin/(area)/crawl-runs/page";
import CrawlRunPage from "@/app/[locale]/admin/(area)/crawl-runs/[runId]/page";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  countCrawlRuns: vi.fn(),
  listCrawlRuns: vi.fn(),
  findCrawlRunRecord: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/server", () => ({ auth: mocks.auth }));
vi.mock("@sift/db", () => mocks);
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  redirect: (url: string) => {
    throw new Error(url);
  },
}));

const run = {
  id: "run-1",
  bankId: "bank-1",
  bank: { nameAr: "بنك الاختبار", nameEn: "Test Bank" },
  status: "failed",
  startedAt: new Date("2026-12-05T09:00:00Z"),
  finishedAt: new Date("2026-12-05T09:05:00Z"),
  pagesFetched: 42,
  candidatesFound: 17,
  requestsCreated: 9,
  errorCount: 3,
};

const history = (locale: string, page?: string) =>
  CrawlRunsPage({
    params: Promise.resolve({ locale }),
    searchParams: Promise.resolve({ page }),
  });
const detail = (locale: string, runId = "run-1") =>
  CrawlRunPage({ params: Promise.resolve({ locale, runId }) });

beforeEach(() => {
  vi.resetAllMocks();
  mocks.auth.mockResolvedValue({ user: { id: "admin", role: "admin" } });
});

it("shows saved statistics and links with a bounded, clamped page", async () => {
  mocks.countCrawlRuns.mockResolvedValue(21);
  mocks.listCrawlRuns.mockResolvedValue([run]);
  const html = renderToStaticMarkup(await history("en", "999"));
  expect(mocks.listCrawlRuns).toHaveBeenCalledWith(
    expect.objectContaining({ offset: 20, limit: 20 }),
  );
  expect(html).toContain("Test Bank");
  expect(html).toContain("Failed");
  for (const n of [42, 17, 9, 3]) expect(html).toContain(`<dd>${n}</dd>`);
  expect(html).toContain(run.startedAt.toISOString());
  expect(html).toContain(run.finishedAt.toISOString());
  expect(html).toContain('href="/en/admin/crawl-runs/run-1"');
  expect(html).toContain("Page 2 of 2");
});

it("shows URL errors as text, a run-level error, and signed changes from the baseline", async () => {
  mocks.findCrawlRunRecord.mockResolvedValue({
    ...run,
    error: "Crawl stopped",
    errors: [{ url: "javascript:alert(1)", detail: "<script>untrusted</script>" }],
    previous: { ...run, id: "previous", pagesFetched: 50, requestsCreated: 7 },
  });
  const html = renderToStaticMarkup(await detail("en"));
  expect(html).toContain("Crawl stopped");
  expect(html).toContain("javascript:alert(1)");
  expect(html).not.toContain('href="javascript:');
  expect(html).toContain("&lt;script&gt;untrusted&lt;/script&gt;");
  expect(html).not.toContain("<script>");
  expect(html).toContain("Showing 1 of 3");
  expect(html).toContain('href="/en/admin/crawl-runs/previous"');
  expect(html).toContain('dir="ltr">-8</bdi>');
  expect(html).toContain('dir="ltr">+2</bdi>');
  expect(html).toContain('dir="ltr">0</bdi>');
});

it("localises a running record with no finish time, previous run, or URL errors", async () => {
  mocks.findCrawlRunRecord.mockResolvedValue({
    ...run,
    status: "running",
    finishedAt: null,
    errorCount: 0,
    errors: [],
    error: null,
    previous: null,
  });
  const html = renderToStaticMarkup(await detail("ar"));
  expect(html).toContain("بنك الاختبار");
  expect(html).toContain("قيد التنفيذ");
  expect(html).toContain("لم يُسجّل وقت الانتهاء");
  expect(html).toContain("لا توجد عملية زحف ناجحة سابقة لهذا البنك.");
  expect(html).toContain("لم تُسجّل أخطاء مرتبطة بروابط محددة.");
});

it("shows an empty history and returns 404 for a missing run", async () => {
  mocks.countCrawlRuns.mockResolvedValue(0);
  mocks.listCrawlRuns.mockResolvedValue([]);
  mocks.findCrawlRunRecord.mockResolvedValue(null);
  expect(renderToStaticMarkup(await history("en"))).toContain("No crawl runs have been recorded.");
  await expect(detail("en", "missing")).rejects.toThrow("NOT_FOUND");
});

it.each([
  [null, "/en/admin/login"],
  [{ user: { id: "reader", role: "user" } }, "NOT_FOUND"],
])("guards both pages before any crawl data is read (%j)", async (session, error) => {
  mocks.auth.mockResolvedValue(session);
  await expect(history("en")).rejects.toThrow(error);
  await expect(detail("en")).rejects.toThrow(error);
  expect(mocks.countCrawlRuns).not.toHaveBeenCalled();
  expect(mocks.listCrawlRuns).not.toHaveBeenCalled();
  expect(mocks.findCrawlRunRecord).not.toHaveBeenCalled();
});
