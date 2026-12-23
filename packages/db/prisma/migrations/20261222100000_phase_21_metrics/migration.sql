-- Phase 21: live statistics and analytics (docs/METRICS.md).
-- Adds durable event/dedupe rows (member activity, accepted messages, match
-- waits) and the idempotent daily rollup table. No message bodies, guest
-- identities or free-text fields are stored by these tables.

-- CreateTable
CREATE TABLE "member_activity_days" (
    "day" DATE NOT NULL,
    "user_id" UUID NOT NULL,
    "first_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "member_activity_days_pkey" PRIMARY KEY ("day","user_id")
);

-- CreateTable
CREATE TABLE "member_activity_hours" (
    "day" DATE NOT NULL,
    "hour" SMALLINT NOT NULL,
    "user_id" UUID NOT NULL,

    CONSTRAINT "member_activity_hours_pkey" PRIMARY KEY ("day","hour","user_id")
);

-- CreateTable
CREATE TABLE "metric_messages" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "channel" VARCHAR(16) NOT NULL,
    "subject_id" VARCHAR(96) NOT NULL,
    "message_id" VARCHAR(96) NOT NULL,
    "day" DATE NOT NULL,
    "hour" SMALLINT NOT NULL,
    "accepted_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "metric_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "match_wait_samples" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "room_type" VARCHAR(8) NOT NULL,
    "outcome" VARCHAR(12) NOT NULL,
    "wait_ms" INTEGER NOT NULL,
    "day" DATE NOT NULL,
    "hour" SMALLINT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "match_wait_samples_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "metric_daily_rollups" (
    "day" DATE NOT NULL,
    "metric" VARCHAR(48) NOT NULL,
    "dimension" VARCHAR(64) NOT NULL DEFAULT 'all',
    "value" BIGINT NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "metric_daily_rollups_pkey" PRIMARY KEY ("day","metric","dimension")
);

-- CreateIndex
CREATE INDEX "member_activity_days_user_id_day_idx" ON "member_activity_days"("user_id", "day");

-- CreateIndex
CREATE INDEX "member_activity_hours_user_id_day_idx" ON "member_activity_hours"("user_id", "day");

-- CreateIndex
CREATE INDEX "member_activity_hours_day_hour_idx" ON "member_activity_hours"("day", "hour");

-- CreateIndex
CREATE UNIQUE INDEX "metric_messages_channel_subject_id_message_id_key" ON "metric_messages"("channel", "subject_id", "message_id");

-- CreateIndex
CREATE INDEX "metric_messages_day_channel_idx" ON "metric_messages"("day", "channel");

-- CreateIndex
CREATE INDEX "metric_messages_accepted_at_idx" ON "metric_messages"("accepted_at");

-- CreateIndex
CREATE INDEX "match_wait_samples_day_room_type_outcome_idx" ON "match_wait_samples"("day", "room_type", "outcome");

-- CreateIndex
CREATE INDEX "match_wait_samples_created_at_idx" ON "match_wait_samples"("created_at");

-- CreateIndex
CREATE INDEX "metric_daily_rollups_metric_day_idx" ON "metric_daily_rollups"("metric", "day");

-- AddForeignKey
ALTER TABLE "member_activity_days" ADD CONSTRAINT "member_activity_days_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "member_activity_hours" ADD CONSTRAINT "member_activity_hours_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
