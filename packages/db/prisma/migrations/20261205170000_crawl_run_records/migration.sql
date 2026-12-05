-- SFT-70 (S-48) / SFT-60 (S-29): a finished crawl run records what it did, so "the catalogue
-- shrank" can be told apart from "the crawler broke".
ALTER TABLE "crawl_run"
  ADD COLUMN "candidates_found" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "requests_created" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "error_count" INTEGER NOT NULL DEFAULT 0,
  -- [{ "url": "...", "detail": "..." }], at most 200 entries; error_count has the full count.
  ADD COLUMN "errors" JSONB NOT NULL DEFAULT '[]';

ALTER TABLE "crawl_run" ADD CONSTRAINT "crawl_run_counts_check"
  CHECK ("pages_fetched" >= 0 AND "cards_found" >= 0 AND "candidates_found" >= 0
         AND "requests_created" >= 0 AND "error_count" >= 0);

-- Older duplicates of a bank's running run (left by killed workers) are closed first.
UPDATE "crawl_run" SET "status" = 'failed', "finished_at" = CURRENT_TIMESTAMP,
  "error" = 'Closed by migration: another run for this bank was also marked running'
WHERE "status" = 'running' AND "id" NOT IN (
  SELECT DISTINCT ON ("bank_id") "id" FROM "crawl_run" WHERE "status" = 'running'
  ORDER BY "bank_id", "started_at" DESC);

-- At most one running crawl per bank, enforced by the database (S-48: no second concurrent run).
CREATE UNIQUE INDEX "crawl_run_one_running_per_bank" ON "crawl_run"("bank_id") WHERE "status" = 'running';
