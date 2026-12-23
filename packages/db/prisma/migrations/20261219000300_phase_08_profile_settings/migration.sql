-- Phase 08 (P08.02, P08.04, P08.05)
-- * privacy switches for presence and common interests (default on, like
--   discoverability);
-- * timestamp of the last password change made from account settings;
-- * staged account-deletion requests (recorded and withdrawable now; the
--   actual removal and cleanup run in Phase 22).

ALTER TABLE "settings" ADD COLUMN "show_presence" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "settings" ADD COLUMN "share_common_interests" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "users" ADD COLUMN "password_changed_at" TIMESTAMPTZ(3);

-- CreateEnum
CREATE TYPE "DeletionRequestStatus" AS ENUM ('PENDING', 'WITHDRAWN', 'COMPLETED');

-- CreateTable
CREATE TABLE "account_deletion_requests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "status" "DeletionRequestStatus" NOT NULL DEFAULT 'PENDING',
    "reason" VARCHAR(300),
    "requested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ(3),

    CONSTRAINT "account_deletion_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "account_deletion_requests_user_id_status_idx" ON "account_deletion_requests"("user_id", "status");

-- AddForeignKey
ALTER TABLE "account_deletion_requests" ADD CONSTRAINT "account_deletion_requests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
