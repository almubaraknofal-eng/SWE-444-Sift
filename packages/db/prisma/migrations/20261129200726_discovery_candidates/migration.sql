-- CreateEnum
CREATE TYPE "discovery_stage" AS ENUM ('sitemap', 'heuristic', 'ai');

-- CreateEnum
CREATE TYPE "discovery_decision" AS ENUM ('candidate', 'rejected', 'pending');

-- CreateTable
CREATE TABLE "discovery_candidate" (
    "id" TEXT NOT NULL,
    "crawl_run_id" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "stage" "discovery_stage" NOT NULL,
    "decision" "discovery_decision" NOT NULL,
    "reason" TEXT NOT NULL,
    "confidence" DOUBLE PRECISION,
    "classifier" TEXT,
    "found_on" TEXT NOT NULL,
    "link_text" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "discovery_candidate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "discovery_candidate_crawl_run_id_decision_idx" ON "discovery_candidate"("crawl_run_id", "decision");

-- CreateIndex
CREATE UNIQUE INDEX "discovery_candidate_crawl_run_id_url_key" ON "discovery_candidate"("crawl_run_id", "url");

-- AddForeignKey
ALTER TABLE "discovery_candidate" ADD CONSTRAINT "discovery_candidate_crawl_run_id_fkey" FOREIGN KEY ("crawl_run_id") REFERENCES "crawl_run"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A classifier's confidence is a probability (SFT-50).
ALTER TABLE "discovery_candidate" ADD CONSTRAINT "discovery_candidate_confidence_check"
  CHECK ("confidence" IS NULL OR ("confidence" >= 0 AND "confidence" <= 1));
