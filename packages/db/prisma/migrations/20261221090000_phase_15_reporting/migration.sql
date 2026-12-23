-- Phase 15 (P15.01-P15.04)
-- * The report vocabulary now names "Inappropriate Behavior" (reference 26)
--   instead of the provisional PRIVACY value; existing rows keep their meaning.
-- * Reporter/author-bound dedupe keys give duplicate-submission prevention a
--   database-level guarantee for both report and feedback intake.
-- * Reports remember the short-lived room they were filed from (context only,
--   never a transcript) so the owner review queue can group them.

ALTER TYPE "ReportCategory" RENAME VALUE 'PRIVACY' TO 'INAPPROPRIATE_BEHAVIOR';

ALTER TABLE "reports" ADD COLUMN "room_ref" VARCHAR(64);
ALTER TABLE "reports" ADD COLUMN "dedupe_key" VARCHAR(160);
CREATE UNIQUE INDEX "reports_dedupe_key_key" ON "reports"("dedupe_key");

ALTER TABLE "reports" ADD CONSTRAINT "reports_room_ref_check" CHECK ("room_ref" IS NULL OR char_length(btrim("room_ref")) BETWEEN 1 AND 64);
ALTER TABLE "reports" ADD CONSTRAINT "reports_dedupe_key_check" CHECK ("dedupe_key" IS NULL OR char_length(btrim("dedupe_key")) BETWEEN 8 AND 160);

ALTER TABLE "feedback" ADD COLUMN "dedupe_key" VARCHAR(160);
CREATE UNIQUE INDEX "feedback_dedupe_key_key" ON "feedback"("dedupe_key");

ALTER TABLE "feedback" ADD CONSTRAINT "feedback_dedupe_key_check" CHECK ("dedupe_key" IS NULL OR char_length(btrim("dedupe_key")) BETWEEN 8 AND 160);
