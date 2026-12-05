CREATE TYPE "discovery_identity" AS ENUM ('new_card', 'potential_change', 'possible_match', 'unresolved');

ALTER TABLE "discovery_candidate"
  ADD COLUMN "identity" "discovery_identity",
  ADD COLUMN "matched_card_id" TEXT,
  ADD CONSTRAINT "discovery_candidate_matched_card_id_fkey"
    FOREIGN KEY ("matched_card_id") REFERENCES "card"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "discovery_candidate_matched_card_id_idx" ON "discovery_candidate"("matched_card_id");

CREATE TABLE "card_url_match" (
  "id" TEXT NOT NULL,
  "card_id" TEXT NOT NULL,
  "previous_url" TEXT NOT NULL,
  "proposed_url" TEXT NOT NULL,
  "card_version" TIMESTAMP(3) NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "confirmed_at" TIMESTAMP(3),
  "confirmed_by" TEXT,
  CONSTRAINT "card_url_match_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "card_url_match_card_id_fkey"
    FOREIGN KEY ("card_id") REFERENCES "card"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "card_url_match_confirmed_by_fkey"
    FOREIGN KEY ("confirmed_by") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "card_url_match_card_id_card_version_proposed_url_key"
  ON "card_url_match"("card_id", "card_version", "proposed_url");
CREATE INDEX "card_url_match_confirmed_at_created_at_idx"
  ON "card_url_match"("confirmed_at", "created_at");
