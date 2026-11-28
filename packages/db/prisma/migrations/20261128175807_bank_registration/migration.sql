-- AlterTable
ALTER TABLE "bank" ADD COLUMN     "crawl_cadence_days" INTEGER NOT NULL DEFAULT 7;

-- AlterTable
ALTER TABLE "bank_entry_url" ADD COLUMN     "locale" "locale";

-- A bank is re-checked at least every 90 days and at most daily (S-28, S-48).
ALTER TABLE "bank" ADD CONSTRAINT "bank_crawl_cadence_days_check"
  CHECK ("crawl_cadence_days" BETWEEN 1 AND 90);
