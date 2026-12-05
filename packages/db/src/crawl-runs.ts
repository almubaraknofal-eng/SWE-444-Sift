/**
 * Crawl run records (SFT-70 S-48, SFT-60 S-29). A run is opened before the crawler contacts the
 * bank and closed with what it did. The database allows one running run per bank (partial unique
 * index `crawl_run_one_running_per_bank`), so two workers can never crawl one bank at once.
 */
import type { CrawlTrigger, Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "./client.js";

type Db = PrismaClient | Prisma.TransactionClient;

const runStats = {
  pagesFetched: true,
  candidatesFound: true,
  requestsCreated: true,
  errorCount: true,
} satisfies Prisma.CrawlRunSelect;

const runSummary = {
  ...runStats,
  id: true,
  bankId: true,
  bank: { select: { nameAr: true, nameEn: true } },
  status: true,
  startedAt: true,
  finishedAt: true,
} satisfies Prisma.CrawlRunSelect;

const newestFirst: Prisma.CrawlRunOrderByWithRelationInput[] = [
  { startedAt: "desc" },
  { id: "desc" },
];

export function countCrawlRuns(db: Db = prisma) {
  return db.crawlRun.count();
}

/** Keep detailed error payloads off the paginated history query. */
export function listCrawlRuns(window: { offset: number; limit: number }, db: Db = prisma) {
  return db.crawlRun.findMany({
    select: runSummary,
    orderBy: newestFirst,
    skip: window.offset,
    take: window.limit,
  });
}

export type CrawlRunSummary = Awaited<ReturnType<typeof listCrawlRuns>>[number];

export async function findCrawlRunRecord(id: string, db: Db = prisma) {
  const row = await db.crawlRun.findUnique({
    where: { id },
    select: { ...runSummary, error: true, errors: true },
  });
  if (!row) return null;
  const previous = await db.crawlRun.findFirst({
    where: { bankId: row.bankId, status: "succeeded", startedAt: { lt: row.startedAt } },
    orderBy: newestFirst,
    select: { ...runStats, id: true, startedAt: true },
  });
  return { ...row, errors: readCrawlRunErrors(row.errors), previous };
}

function readCrawlRunErrors(value: Prisma.JsonValue): CrawlRunError[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) =>
    entry &&
    typeof entry === "object" &&
    !Array.isArray(entry) &&
    typeof entry.url === "string" &&
    entry.url.trim() &&
    typeof entry.detail === "string" &&
    entry.detail.trim()
      ? [{ url: entry.url, detail: entry.detail }]
      : [],
  );
}

/** A run still `running` after this long belongs to a worker that died. */
export const STALE_RUN_MS = 6 * 60 * 60 * 1000;
/** Errors kept per run; `errorCount` keeps the full count. */
export const MAX_RECORDED_ERRORS = 200;

export type StartCrawlRunResult =
  | { started: true; runId: string; closedStaleRunId: string | null }
  | { started: false; reason: "already_running"; runId: string };

/**
 * Open a run for a bank, unless one is already running. A running run older than `staleMs` is
 * closed as failed first (its worker was killed mid-crawl).
 */
export async function startCrawlRun(
  bankId: string,
  trigger: CrawlTrigger,
  options: { now?: Date; staleMs?: number } = {},
  db: PrismaClient = prisma,
): Promise<StartCrawlRunResult> {
  const now = options.now ?? new Date();
  const staleMs = options.staleMs ?? STALE_RUN_MS;
  try {
    return await db.$transaction(async (tx) => {
      const running = await tx.crawlRun.findFirst({
        where: { bankId, status: "running" },
        select: { id: true, startedAt: true },
      });
      let closedStaleRunId: string | null = null;
      if (running) {
        if (now.getTime() - running.startedAt.getTime() < staleMs)
          return { started: false, reason: "already_running", runId: running.id } as const;
        const closed = await tx.crawlRun.updateMany({
          where: { id: running.id, status: "running" },
          data: {
            status: "failed",
            finishedAt: now,
            error: "Abandoned: still marked running after its worker stopped",
          },
        });
        if (closed.count) closedStaleRunId = running.id;
      }
      const run = await tx.crawlRun.create({
        data: { bankId, trigger, status: "running", startedAt: now },
        select: { id: true },
      });
      return { started: true, runId: run.id, closedStaleRunId } as const;
    });
  } catch (error) {
    // Another worker opened a run between our read and our insert: the index refused ours.
    if ((error as { code?: string }).code === "P2002") {
      const running = await db.crawlRun.findFirst({
        where: { bankId, status: "running" },
        select: { id: true },
      });
      if (running) return { started: false, reason: "already_running", runId: running.id };
    }
    throw error;
  }
}

export interface CrawlRunError {
  url: string;
  detail: string;
}

export interface FinishCrawlRun {
  status: "succeeded" | "failed" | "aborted_guard";
  pagesFetched: number;
  candidatesFound: number;
  cardsFound: number;
  requestsCreated: number;
  errors: CrawlRunError[];
  /** Why a failed run failed, in one line. */
  error?: string | null;
  now?: Date;
}

/** Close a run with what it did. Only a running run can be closed. */
export async function finishCrawlRun(
  runId: string,
  result: FinishCrawlRun,
  db: PrismaClient | Prisma.TransactionClient = prisma,
): Promise<void> {
  const { count } = await db.crawlRun.updateMany({
    where: { id: runId, status: "running" },
    data: {
      status: result.status,
      finishedAt: result.now ?? new Date(),
      pagesFetched: result.pagesFetched,
      candidatesFound: result.candidatesFound,
      cardsFound: result.cardsFound,
      requestsCreated: result.requestsCreated,
      errorCount: result.errors.length,
      errors: result.errors.slice(0, MAX_RECORDED_ERRORS).map((e) => ({
        url: e.url,
        detail: e.detail.slice(0, 500),
      })) as unknown as Prisma.InputJsonValue,
      error: result.error?.slice(0, 2000) ?? null,
    },
  });
  if (count !== 1) throw new Error(`Crawl run ${runId} is not running`);
}
