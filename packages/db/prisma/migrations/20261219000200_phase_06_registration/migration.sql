-- Phase 06 (P06.04): Argon2id hash of the normalised recovery answer
-- ("What is your favorite food?"). Only the hash is stored; nullable so
-- accounts created by earlier phases/fixtures remain valid.
ALTER TABLE "users" ADD COLUMN "food_answer_hash" VARCHAR(255);
