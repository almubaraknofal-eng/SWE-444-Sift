/**
 * Reading crawl run records for administrators (SFT-60 S-29): what each run did, compared with
 * the bank's previous successful run, so a shrinking catalogue can be told from a broken crawl.
 */
import type { PrismaClient } from "@prisma/client";
import { prisma } from "./client.js";
import type { CrawlRunError } from "./crawl-runs.js";

const runSelect = {
  id: true,
  bankId: true,
  trigger: true,
  status: true,
  startedAt: true,
  finishedAt: true,
  pagesFetched: true,
  candidatesFound: true,
  requestsCreated: true,
  errorCount: true,
  error: true,
  bank: { select: { nameAr: true, nameEn: true } },
} as const;

/** The latest runs, newest first, each with the bank's previous successful run beside it. */
export async function listCrawlRuns(
  options: { bankId?: string; take?: number } = {},
  db: PrismaClient = prisma,
) {
  const runs = await db.crawlRun.findMany({
    where: options.bankId ? { bankId: options.bankId } : {},
    orderBy: [{ startedAt: "desc" }, { id: "asc" }],
    take: Math.min(options.take ?? 50, 200),
    select: runSelect,
  });
  return Promise.all(
    runs.map(async (run) => ({ ...run, previous: await previousSuccessfulRun(run, db) })),
  );
}

export type CrawlRunRow = Awaited<ReturnType<typeof listCrawlRuns>>[number];

function previousSuccessfulRun(
  run: { id: string; bankId: string; startedAt: Date },
  db: PrismaClient,
) {
  return db.crawlRun.findFirst({
    where: {
      bankId: run.bankId,
      status: "succeeded",
      startedAt: { lt: run.startedAt },
      id: { not: run.id },
    },
    orderBy: { startedAt: "desc" },
    select: { id: true, startedAt: true, pagesFetched: true, candidatesFound: true },
  });
}

/** One run with its errors (and the URLs that produced them) and its discovery summary. */
export async function findCrawlRun(id: string, db: PrismaClient = prisma) {
  const run = await db.crawlRun.findUnique({
    where: { id },
    select: { ...runSelect, errors: true },
  });
  if (!run) return null;
  const [previous, decisions] = await Promise.all([
    previousSuccessfulRun(run, db),
    db.discoveryCandidate.groupBy({
      by: ["decision"],
      where: { crawlRunId: id },
      _count: { _all: true },
    }),
  ]);
  return {
    ...run,
    errors: (Array.isArray(run.errors) ? run.errors : []) as unknown as CrawlRunError[],
    previous,
    discovery: Object.fromEntries(decisions.map((d) => [d.decision, d._count._all])) as Partial<
      Record<"candidate" | "rejected" | "pending", number>
    >,
  };
}

export type CrawlRunDetail = NonNullable<Awaited<ReturnType<typeof findCrawlRun>>>;
