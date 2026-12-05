/**
 * Read a crawl run's card-page discovery trail (SFT-50), for an administrator.
 *
 *   pnpm --filter @sift/db db:discovery              latest 10 runs with their counts
 *   pnpm --filter @sift/db db:discovery <runId>      every URL: stage, decision, reason
 *   pnpm --filter @sift/db db:discovery <runId> --json   the same rows as JSON
 *
 * Read-only.
 */
import { PrismaClient } from "@prisma/client";
import { findDiscoveryCandidates } from "../src/discovery.js";

const prisma = new PrismaClient();
const [runId, format] = process.argv.slice(2);

async function main() {
  if (!runId) {
    const runs = await prisma.crawlRun.findMany({
      orderBy: { startedAt: "desc" },
      take: 10,
      select: {
        id: true,
        startedAt: true,
        status: true,
        bank: { select: { slug: true } },
        _count: { select: { discoveryCandidates: true } },
      },
    });
    console.table(
      runs.map((run) => ({
        run: run.id,
        bank: run.bank.slug,
        started: run.startedAt.toISOString(),
        status: run.status,
        urls: run._count.discoveryCandidates,
      })),
    );
    return;
  }
  const rows = await findDiscoveryCandidates(runId, {}, prisma);
  if (format === "--json") {
    console.log(JSON.stringify(rows, null, 2));
    return;
  }
  if (!rows.length) {
    console.log("No discovery records for crawl run " + runId);
    return;
  }
  console.table(
    rows.map((row) => ({
      stage: row.stage,
      decision: row.decision,
      identity: row.identity ?? "",
      matchedCard: row.matchedCardId ?? "",
      url: row.url,
      reason: row.reason,
      confidence: row.confidence ?? "",
      classifier: row.classifier ?? "",
    })),
  );
  const count = (decision: string) => rows.filter((row) => row.decision === decision).length;
  console.log(
    count("candidate") +
      " candidates, " +
      count("rejected") +
      " rejected, " +
      count("pending") +
      " pending",
  );
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
