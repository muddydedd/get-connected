-- CreateEnum
CREATE TYPE "UniversityRequestStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- AlterTable
ALTER TABLE "interests" ADD COLUMN     "aliases" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "search_text" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "universities" ADD COLUMN     "aliases" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "name_bn" VARCHAR(160),
ADD COLUMN     "search_text" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "website" VARCHAR(200);

-- CreateTable
CREATE TABLE "university_requests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "public_ref" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" VARCHAR(160) NOT NULL,
    "city" VARCHAR(64),
    "website" VARCHAR(200),
    "note" VARCHAR(500),
    "status" "UniversityRequestStatus" NOT NULL DEFAULT 'PENDING',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewed_at" TIMESTAMPTZ(3),

    CONSTRAINT "university_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subjects" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "slug" VARCHAR(96) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "short_name" VARCHAR(24) NOT NULL,
    "category" VARCHAR(48) NOT NULL,
    "aliases" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "search_text" TEXT NOT NULL DEFAULT '',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "subjects_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "university_requests_public_ref_key" ON "university_requests"("public_ref");

-- CreateIndex
CREATE INDEX "university_requests_status_created_at_idx" ON "university_requests"("status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "subjects_slug_key" ON "subjects"("slug");

-- CreateIndex
CREATE INDEX "subjects_category_sort_order_idx" ON "subjects"("category", "sort_order");

-- CreateIndex
CREATE INDEX "subjects_is_active_sort_order_idx" ON "subjects"("is_active", "sort_order");

-- CreateIndex
CREATE INDEX "interests_category_sort_order_idx" ON "interests"("category", "sort_order");

-- Phase 03 catalog checks -------------------------------------------------
ALTER TABLE "subjects" ADD CONSTRAINT "subjects_name_length_check" CHECK (char_length(btrim("name")) >= 2);
ALTER TABLE "subjects" ADD CONSTRAINT "subjects_short_name_check" CHECK (char_length(btrim("short_name")) >= 1);
ALTER TABLE "subjects" ADD CONSTRAINT "subjects_sort_order_check" CHECK ("sort_order" >= 0);
ALTER TABLE "university_requests" ADD CONSTRAINT "university_requests_name_length_check" CHECK (char_length(btrim("name")) >= 2);
ALTER TABLE "university_requests" ADD CONSTRAINT "university_requests_reviewed_check" CHECK (("status" = 'PENDING') = ("reviewed_at" IS NULL));
