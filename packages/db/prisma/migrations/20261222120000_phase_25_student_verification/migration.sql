-- Student-email verification (post-handoff owner feature).
--
-- Member accounts created from now on are tied to a university email address
-- verified through Google and to the Google account's `sub` claim. Both columns
-- are nullable so existing members and the owner row stay valid, and both are
-- unique: one member account per university email and per Google account
-- (PostgreSQL unique indexes allow any number of NULLs).
ALTER TABLE "users"
  ADD COLUMN "email" VARCHAR(254),
  ADD COLUMN "email_verified_at" TIMESTAMPTZ(3),
  ADD COLUMN "google_subject_id" VARCHAR(255);

CREATE UNIQUE INDEX "users_email_key" ON "users"("email");
CREATE UNIQUE INDEX "users_google_subject_id_key" ON "users"("google_subject_id");
