/**
 * A disposable PostgreSQL for the email tests: PGlite in memory, every repository migration
 * applied, reached by Prisma over a local socket. No external database, so these tests run in
 * CI and never touch the app's DATABASE_URL.
 */
import { readFile, readdir } from "node:fs/promises";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { PrismaClient } from "@sift/db";

const migrationsDir = fileURLToPath(
  new URL("../../../../packages/db/prisma/migrations", import.meta.url),
);

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

export interface TestDatabase {
  db: PrismaClient;
  close(): Promise<void>;
}

export async function startTestDatabase(): Promise<TestDatabase> {
  // The SFT-47 migration creates the pg_trgm extension, which PGlite ships but does not load.
  const pg = await PGlite.create({ extensions: { pg_trgm } });
  const migrations = (await readdir(migrationsDir, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const name of migrations)
    await pg.exec(await readFile(join(migrationsDir, name, "migration.sql"), "utf8"));
  const port = await freePort();
  const socket = new PGLiteSocketServer({ db: pg, host: "127.0.0.1", port, maxConnections: 4 });
  await socket.start();
  const db = new PrismaClient({
    datasourceUrl: `postgresql://postgres:postgres@127.0.0.1:${port}/postgres?schema=public&connection_limit=1&pgbouncer=true`,
  });
  return {
    db,
    async close() {
      await db.$disconnect();
      await socket.stop();
      await pg.close();
    },
  };
}

/** A bank with a registered site, a published card on it, and its source. */
export async function seedCard(
  db: PrismaClient,
  options: { slug: string; nameEn: string; nameAr: string; annualFee?: number },
) {
  const bank = await db.bank.upsert({
    where: { slug: "testbank" },
    update: {},
    create: {
      slug: "testbank",
      nameAr: "بنك الاختبار",
      nameEn: "Test Bank",
      homepageUrl: "https://bank.example/",
      entryUrls: { create: { url: "https://bank.example/" } },
    },
  });
  const source = await db.source.create({
    data: {
      bankId: bank.id,
      url: `https://bank.example/cards/${options.slug}`,
      sourceType: "html",
      fetchedAt: new Date("2026-12-01T00:00:00Z"),
    },
  });
  return db.card.create({
    data: {
      bankId: bank.id,
      canonicalUrl: `https://bank.example/cards/${options.slug}`,
      normalisedName: options.slug,
      status: "published",
      rewardType: "cashback",
      sourceId: source.id,
      verifiedAt: new Date("2026-12-01T00:00:00Z"),
      publishedAt: new Date("2026-12-01T00:00:00Z"),
      translations: {
        create: [
          { locale: "en", name: options.nameEn },
          { locale: "ar", name: options.nameAr },
        ],
      },
      fee: { create: { annualFee: options.annualFee ?? 300 } },
      rewardTiers: {
        create: {
          rewardType: "cashback",
          spendingCategory: "general",
          rate: 1,
          rateUnit: "percent",
          sortOrder: 0,
        },
      },
    },
  });
}
