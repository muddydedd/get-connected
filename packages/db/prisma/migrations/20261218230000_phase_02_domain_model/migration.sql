-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('MEMBER', 'OWNER');

-- CreateEnum
CREATE TYPE "AccountStatus" AS ENUM ('ACTIVE', 'SUSPENDED', 'BANNED');

-- CreateEnum
CREATE TYPE "Gender" AS ENUM ('MALE', 'FEMALE');

-- CreateEnum
CREATE TYPE "ThemeKey" AS ENUM ('CRIMSON_NIGHT', 'SAKURA_PINK', 'MONOCHROME', 'PURE_LIGHT');

-- CreateEnum
CREATE TYPE "ProfileCollection" AS ENUM ('CRIMSON_SAMURAI', 'SAKURA_CASSETTE');

-- CreateEnum
CREATE TYPE "AgeVisibility" AS ENUM ('SHOWN', 'HIDDEN');

-- CreateEnum
CREATE TYPE "UniversityType" AS ENUM ('PUBLIC', 'PRIVATE', 'INTERNATIONAL');

-- CreateEnum
CREATE TYPE "FriendRequestStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ConversationKind" AS ENUM ('DIRECT', 'GROUP');

-- CreateEnum
CREATE TYPE "MessageKind" AS ENUM ('TEXT', 'SYSTEM');

-- CreateEnum
CREATE TYPE "NotificationType" AS ENUM ('FRIEND_REQUEST', 'FRIEND_ACCEPTED', 'MESSAGE', 'ROOM_INVITE', 'GAME_INVITE', 'MODERATION', 'REPORT_UPDATE', 'SYSTEM');

-- CreateEnum
CREATE TYPE "ReportTargetType" AS ENUM ('MEMBER', 'GUEST', 'MESSAGE');

-- CreateEnum
CREATE TYPE "ReportCategory" AS ENUM ('HARASSMENT', 'ABUSIVE_LANGUAGE', 'BULLYING', 'HATE_SPEECH', 'SEXUAL_MISCONDUCT', 'SPAM', 'IMPERSONATION', 'THREATS', 'PRIVACY', 'OTHER');

-- CreateEnum
CREATE TYPE "ReportStatus" AS ENUM ('PENDING', 'UNDER_REVIEW', 'RESOLVED', 'DISMISSED');

-- CreateEnum
CREATE TYPE "EvidenceKind" AS ENUM ('TEXT', 'MESSAGE_REF', 'INTERACTION');

-- CreateEnum
CREATE TYPE "ModerationSource" AS ENUM ('AUTOMATED', 'OWNER', 'SYSTEM');

-- CreateEnum
CREATE TYPE "ModerationAction" AS ENUM ('WARNING', 'LIFELINE_DEDUCTED', 'PENALTY_APPLIED', 'PENALTY_LIFTED', 'SUSPENDED', 'BANNED', 'UNBANNED', 'RESTORED', 'NOTE');

-- CreateEnum
CREATE TYPE "AppealStatus" AS ENUM ('OPEN', 'UNDER_REVIEW', 'GRANTED', 'DENIED');

-- CreateEnum
CREATE TYPE "FeedbackCategory" AS ENUM ('GENERAL_FEEDBACK', 'BUG_REPORT', 'FEATURE_REQUEST', 'UI_UX', 'MATCHMAKING', 'GAMES', 'SAFETY_MODERATION', 'OTHER');

-- CreateEnum
CREATE TYPE "FeedbackStatus" AS ENUM ('NEW', 'REVIEWED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "GameType" AS ENUM ('LUDO', 'CHESS');

-- CreateEnum
CREATE TYPE "GameSettlementStatus" AS ENUM ('COMPLETED', 'ABORTED');

-- CreateEnum
CREATE TYPE "GameOutcome" AS ENUM ('WIN', 'LOSS', 'DRAW');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "public_ref" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tag" VARCHAR(4) NOT NULL,
    "nickname" VARCHAR(20) NOT NULL,
    "nickname_lookup" VARCHAR(40) NOT NULL,
    "password_hash" VARCHAR(255) NOT NULL,
    "gender" "Gender" NOT NULL,
    "date_of_birth" DATE NOT NULL,
    "role" "UserRole" NOT NULL DEFAULT 'MEMBER',
    "owner_slot" BOOLEAN,
    "status" "AccountStatus" NOT NULL DEFAULT 'ACTIVE',
    "university_id" UUID,
    "department_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "profiles" (
    "user_id" UUID NOT NULL,
    "avatar_key" VARCHAR(8) NOT NULL DEFAULT 'av-01',
    "bio" VARCHAR(300),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "profiles_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "settings" (
    "user_id" UUID NOT NULL,
    "theme" "ThemeKey" NOT NULL DEFAULT 'CRIMSON_NIGHT',
    "profile_collection" "ProfileCollection" NOT NULL DEFAULT 'CRIMSON_SAMURAI',
    "effects_enabled" BOOLEAN NOT NULL DEFAULT true,
    "reduce_motion" BOOLEAN NOT NULL DEFAULT false,
    "age_visibility" "AgeVisibility" NOT NULL DEFAULT 'HIDDEN',
    "discoverable" BOOLEAN NOT NULL DEFAULT true,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "settings_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "sessions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "token_hash" VARCHAR(128) NOT NULL,
    "user_agent_label" VARCHAR(120),
    "ip_hash" VARCHAR(64),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used_at" TIMESTAMPTZ(3),
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),
    "revoked_reason" VARCHAR(32),

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recovery_codes" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "code_hash" VARCHAR(255) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "used_at" TIMESTAMPTZ(3),

    CONSTRAINT "recovery_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "universities" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "slug" VARCHAR(64) NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "short_name" VARCHAR(16) NOT NULL,
    "type" "UniversityType" NOT NULL DEFAULT 'PUBLIC',
    "city" VARCHAR(64),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "universities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "departments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "university_id" UUID NOT NULL,
    "slug" VARCHAR(96) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "is_custom" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "departments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "interests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "slug" VARCHAR(48) NOT NULL,
    "label" VARCHAR(64) NOT NULL,
    "icon" VARCHAR(32),
    "category" VARCHAR(32),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "interests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hobbies" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "slug" VARCHAR(48) NOT NULL,
    "label" VARCHAR(40) NOT NULL,
    "is_suggested" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hobbies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_interests" (
    "user_id" UUID NOT NULL,
    "interest_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_interests_pkey" PRIMARY KEY ("user_id","interest_id")
);

-- CreateTable
CREATE TABLE "user_hobbies" (
    "user_id" UUID NOT NULL,
    "hobby_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_hobbies_pkey" PRIMARY KEY ("user_id","hobby_id")
);

-- CreateTable
CREATE TABLE "friend_requests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sender_id" UUID NOT NULL,
    "receiver_id" UUID NOT NULL,
    "pair_key" VARCHAR(73) NOT NULL,
    "pending_key" VARCHAR(73),
    "status" "FriendRequestStatus" NOT NULL DEFAULT 'PENDING',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "responded_at" TIMESTAMPTZ(3),

    CONSTRAINT "friend_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "friendships" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_one_id" UUID NOT NULL,
    "user_two_id" UUID NOT NULL,
    "pair_key" VARCHAR(73) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "friendships_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "blocks" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "blocker_id" UUID NOT NULL,
    "blocked_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "blocks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "conversations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "public_ref" UUID NOT NULL DEFAULT gen_random_uuid(),
    "kind" "ConversationKind" NOT NULL,
    "pair_key" VARCHAR(73),
    "title" VARCHAR(80),
    "user_one_id" UUID,
    "user_two_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "conversation_participants" (
    "conversation_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "joined_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "conversation_participants_pkey" PRIMARY KEY ("conversation_id","user_id")
);

-- CreateTable
CREATE TABLE "messages" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "public_ref" UUID NOT NULL DEFAULT gen_random_uuid(),
    "conversation_id" UUID NOT NULL,
    "sender_id" UUID,
    "kind" "MessageKind" NOT NULL DEFAULT 'TEXT',
    "body" VARCHAR(2000) NOT NULL,
    "client_message_id" VARCHAR(64),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "read_cursors" (
    "conversation_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "last_read_at" TIMESTAMPTZ(3) NOT NULL,
    "last_read_message_id" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "read_cursors_pkey" PRIMARY KEY ("conversation_id","user_id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "public_ref" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "actor_id" UUID,
    "type" "NotificationType" NOT NULL,
    "title" VARCHAR(120) NOT NULL,
    "body" VARCHAR(500),
    "data" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "read_at" TIMESTAMPTZ(3),
    "dismissed_at" TIMESTAMPTZ(3),
    "expires_at" TIMESTAMPTZ(3),

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reports" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "public_ref" UUID NOT NULL DEFAULT gen_random_uuid(),
    "reporter_user_id" UUID,
    "reporter_guest_ref" VARCHAR(64),
    "target_type" "ReportTargetType" NOT NULL,
    "target_user_id" UUID,
    "target_guest_ref" VARCHAR(64),
    "target_ref" VARCHAR(128) NOT NULL,
    "category" "ReportCategory" NOT NULL,
    "description" VARCHAR(2000) NOT NULL,
    "status" "ReportStatus" NOT NULL DEFAULT 'PENDING',
    "owner_notes" VARCHAR(2000),
    "reviewed_by_user_id" UUID,
    "reviewed_at" TIMESTAMPTZ(3),
    "resolved_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "evidence" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "report_id" UUID NOT NULL,
    "kind" "EvidenceKind" NOT NULL DEFAULT 'TEXT',
    "content" VARCHAR(4000) NOT NULL,
    "source_ref" VARCHAR(128),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "evidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "moderation_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "target_user_id" UUID,
    "guest_ref" VARCHAR(64),
    "actor_user_id" UUID,
    "source" "ModerationSource" NOT NULL DEFAULT 'AUTOMATED',
    "action" "ModerationAction" NOT NULL,
    "rule_code" VARCHAR(64),
    "rule_version" VARCHAR(16),
    "category" VARCHAR(32),
    "lifelines_before" INTEGER,
    "lifelines_after" INTEGER,
    "penalty_id" UUID,
    "dedupe_key" VARCHAR(128),
    "metadata" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "moderation_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "penalties" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "public_ref" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID,
    "guest_ref" VARCHAR(64),
    "source" "ModerationSource" NOT NULL,
    "reason" VARCHAR(200) NOT NULL,
    "rule_code" VARCHAR(64),
    "starts_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "lifted_at" TIMESTAMPTZ(3),
    "lifted_by_user_id" UUID,
    "lift_reason" VARCHAR(200),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "penalties_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "appeals" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "public_ref" UUID NOT NULL DEFAULT gen_random_uuid(),
    "penalty_id" UUID,
    "user_id" UUID,
    "guest_ref" VARCHAR(64),
    "message" VARCHAR(2000) NOT NULL,
    "status" "AppealStatus" NOT NULL DEFAULT 'OPEN',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewed_at" TIMESTAMPTZ(3),
    "reviewed_by_user_id" UUID,
    "resolution_note" VARCHAR(1000),

    CONSTRAINT "appeals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "feedback" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "public_ref" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID,
    "guest_ref" VARCHAR(64),
    "nickname" VARCHAR(40),
    "rating" INTEGER,
    "category" "FeedbackCategory" NOT NULL DEFAULT 'GENERAL_FEEDBACK',
    "body" VARCHAR(4000) NOT NULL,
    "status" "FeedbackStatus" NOT NULL DEFAULT 'NEW',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewed_at" TIMESTAMPTZ(3),
    "reviewed_by_user_id" UUID,
    "archived_at" TIMESTAMPTZ(3),

    CONSTRAINT "feedback_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "game_results" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "public_ref" UUID NOT NULL DEFAULT gen_random_uuid(),
    "game_type" "GameType" NOT NULL,
    "game_key" VARCHAR(64) NOT NULL,
    "player_count" INTEGER NOT NULL,
    "status" "GameSettlementStatus" NOT NULL DEFAULT 'COMPLETED',
    "conversation_ref" VARCHAR(64),
    "started_at" TIMESTAMPTZ(3),
    "ended_at" TIMESTAMPTZ(3) NOT NULL,
    "settled_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "game_results_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "game_participants" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "game_result_id" UUID NOT NULL,
    "user_id" UUID,
    "seat" INTEGER NOT NULL,
    "outcome" "GameOutcome" NOT NULL,
    "rank" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "game_participants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "match_history" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "game_result_id" UUID NOT NULL,
    "game_type" "GameType" NOT NULL,
    "outcome" "GameOutcome" NOT NULL,
    "player_count" INTEGER NOT NULL,
    "played_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "match_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "analytics_buckets" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "day" DATE NOT NULL,
    "metric" VARCHAR(48) NOT NULL,
    "dimension" VARCHAR(64) NOT NULL DEFAULT 'all',
    "value" BIGINT NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "analytics_buckets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admin_audit_logs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "actor_user_id" UUID,
    "action" VARCHAR(64) NOT NULL,
    "target_type" VARCHAR(32),
    "target_ref" VARCHAR(128),
    "reason" VARCHAR(500),
    "request_id" VARCHAR(64),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admin_audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_public_ref_key" ON "users"("public_ref");

-- CreateIndex
CREATE UNIQUE INDEX "users_tag_key" ON "users"("tag");

-- CreateIndex
CREATE UNIQUE INDEX "users_owner_slot_key" ON "users"("owner_slot");

-- CreateIndex
CREATE INDEX "users_nickname_lookup_idx" ON "users"("nickname_lookup");

-- CreateIndex
CREATE INDEX "users_university_id_idx" ON "users"("university_id");

-- CreateIndex
CREATE INDEX "users_department_id_idx" ON "users"("department_id");

-- CreateIndex
CREATE INDEX "users_status_idx" ON "users"("status");

-- CreateIndex
CREATE UNIQUE INDEX "sessions_token_hash_key" ON "sessions"("token_hash");

-- CreateIndex
CREATE INDEX "sessions_user_id_expires_at_idx" ON "sessions"("user_id", "expires_at");

-- CreateIndex
CREATE INDEX "sessions_expires_at_idx" ON "sessions"("expires_at");

-- CreateIndex
CREATE INDEX "recovery_codes_user_id_used_at_idx" ON "recovery_codes"("user_id", "used_at");

-- CreateIndex
CREATE UNIQUE INDEX "universities_slug_key" ON "universities"("slug");

-- CreateIndex
CREATE INDEX "universities_type_is_active_idx" ON "universities"("type", "is_active");

-- CreateIndex
CREATE INDEX "universities_is_active_sort_order_idx" ON "universities"("is_active", "sort_order");

-- CreateIndex
CREATE INDEX "departments_university_id_name_idx" ON "departments"("university_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "departments_university_id_slug_key" ON "departments"("university_id", "slug");

-- CreateIndex
CREATE UNIQUE INDEX "interests_slug_key" ON "interests"("slug");

-- CreateIndex
CREATE INDEX "interests_is_active_sort_order_idx" ON "interests"("is_active", "sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "hobbies_slug_key" ON "hobbies"("slug");

-- CreateIndex
CREATE INDEX "hobbies_is_suggested_label_idx" ON "hobbies"("is_suggested", "label");

-- CreateIndex
CREATE INDEX "user_interests_interest_id_idx" ON "user_interests"("interest_id");

-- CreateIndex
CREATE INDEX "user_hobbies_hobby_id_idx" ON "user_hobbies"("hobby_id");

-- CreateIndex
CREATE UNIQUE INDEX "friend_requests_pending_key_key" ON "friend_requests"("pending_key");

-- CreateIndex
CREATE INDEX "friend_requests_receiver_id_status_created_at_idx" ON "friend_requests"("receiver_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "friend_requests_sender_id_status_created_at_idx" ON "friend_requests"("sender_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "friend_requests_pair_key_created_at_idx" ON "friend_requests"("pair_key", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "friendships_pair_key_key" ON "friendships"("pair_key");

-- CreateIndex
CREATE INDEX "friendships_user_two_id_idx" ON "friendships"("user_two_id");

-- CreateIndex
CREATE INDEX "friendships_user_one_id_created_at_idx" ON "friendships"("user_one_id", "created_at");

-- CreateIndex
CREATE INDEX "blocks_blocked_id_idx" ON "blocks"("blocked_id");

-- CreateIndex
CREATE UNIQUE INDEX "blocks_blocker_id_blocked_id_key" ON "blocks"("blocker_id", "blocked_id");

-- CreateIndex
CREATE UNIQUE INDEX "conversations_public_ref_key" ON "conversations"("public_ref");

-- CreateIndex
CREATE UNIQUE INDEX "conversations_pair_key_key" ON "conversations"("pair_key");

-- CreateIndex
CREATE INDEX "conversations_updated_at_idx" ON "conversations"("updated_at" DESC);

-- CreateIndex
CREATE INDEX "conversation_participants_user_id_idx" ON "conversation_participants"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "messages_public_ref_key" ON "messages"("public_ref");

-- CreateIndex
CREATE INDEX "messages_conversation_id_created_at_id_idx" ON "messages"("conversation_id", "created_at", "id");

-- CreateIndex
CREATE UNIQUE INDEX "messages_conversation_id_sender_id_client_message_id_key" ON "messages"("conversation_id", "sender_id", "client_message_id");

-- CreateIndex
CREATE INDEX "read_cursors_user_id_idx" ON "read_cursors"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "notifications_public_ref_key" ON "notifications"("public_ref");

-- CreateIndex
CREATE INDEX "notifications_user_id_read_at_created_at_idx" ON "notifications"("user_id", "read_at", "created_at");

-- CreateIndex
CREATE INDEX "notifications_user_id_dismissed_at_idx" ON "notifications"("user_id", "dismissed_at");

-- CreateIndex
CREATE INDEX "notifications_expires_at_idx" ON "notifications"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "reports_public_ref_key" ON "reports"("public_ref");

-- CreateIndex
CREATE INDEX "reports_status_created_at_idx" ON "reports"("status", "created_at");

-- CreateIndex
CREATE INDEX "reports_target_user_id_created_at_idx" ON "reports"("target_user_id", "created_at");

-- CreateIndex
CREATE INDEX "reports_reporter_user_id_created_at_idx" ON "reports"("reporter_user_id", "created_at");

-- CreateIndex
CREATE INDEX "reports_category_created_at_idx" ON "reports"("category", "created_at");

-- CreateIndex
CREATE INDEX "evidence_report_id_idx" ON "evidence"("report_id");

-- CreateIndex
CREATE INDEX "evidence_created_at_idx" ON "evidence"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "moderation_events_dedupe_key_key" ON "moderation_events"("dedupe_key");

-- CreateIndex
CREATE INDEX "moderation_events_target_user_id_created_at_idx" ON "moderation_events"("target_user_id", "created_at");

-- CreateIndex
CREATE INDEX "moderation_events_guest_ref_created_at_idx" ON "moderation_events"("guest_ref", "created_at");

-- CreateIndex
CREATE INDEX "moderation_events_action_created_at_idx" ON "moderation_events"("action", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "penalties_public_ref_key" ON "penalties"("public_ref");

-- CreateIndex
CREATE INDEX "penalties_user_id_expires_at_idx" ON "penalties"("user_id", "expires_at");

-- CreateIndex
CREATE INDEX "penalties_guest_ref_expires_at_idx" ON "penalties"("guest_ref", "expires_at");

-- CreateIndex
CREATE INDEX "penalties_expires_at_idx" ON "penalties"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "appeals_public_ref_key" ON "appeals"("public_ref");

-- CreateIndex
CREATE INDEX "appeals_status_created_at_idx" ON "appeals"("status", "created_at");

-- CreateIndex
CREATE INDEX "appeals_user_id_idx" ON "appeals"("user_id");

-- CreateIndex
CREATE INDEX "appeals_penalty_id_idx" ON "appeals"("penalty_id");

-- CreateIndex
CREATE UNIQUE INDEX "feedback_public_ref_key" ON "feedback"("public_ref");

-- CreateIndex
CREATE INDEX "feedback_status_created_at_idx" ON "feedback"("status", "created_at");

-- CreateIndex
CREATE INDEX "feedback_category_created_at_idx" ON "feedback"("category", "created_at");

-- CreateIndex
CREATE INDEX "feedback_rating_idx" ON "feedback"("rating");

-- CreateIndex
CREATE UNIQUE INDEX "game_results_public_ref_key" ON "game_results"("public_ref");

-- CreateIndex
CREATE INDEX "game_results_game_type_settled_at_idx" ON "game_results"("game_type", "settled_at");

-- CreateIndex
CREATE INDEX "game_results_settled_at_idx" ON "game_results"("settled_at");

-- CreateIndex
CREATE UNIQUE INDEX "game_results_game_type_game_key_key" ON "game_results"("game_type", "game_key");

-- CreateIndex
CREATE INDEX "game_participants_user_id_game_result_id_idx" ON "game_participants"("user_id", "game_result_id");

-- CreateIndex
CREATE UNIQUE INDEX "game_participants_game_result_id_seat_key" ON "game_participants"("game_result_id", "seat");

-- CreateIndex
CREATE UNIQUE INDEX "game_participants_game_result_id_rank_key" ON "game_participants"("game_result_id", "rank");

-- CreateIndex
CREATE INDEX "match_history_user_id_played_at_idx" ON "match_history"("user_id", "played_at" DESC);

-- CreateIndex
CREATE INDEX "match_history_game_type_played_at_idx" ON "match_history"("game_type", "played_at");

-- CreateIndex
CREATE UNIQUE INDEX "match_history_user_id_game_result_id_key" ON "match_history"("user_id", "game_result_id");

-- CreateIndex
CREATE INDEX "analytics_buckets_metric_day_idx" ON "analytics_buckets"("metric", "day");

-- CreateIndex
CREATE UNIQUE INDEX "analytics_buckets_day_metric_dimension_key" ON "analytics_buckets"("day", "metric", "dimension");

-- CreateIndex
CREATE INDEX "admin_audit_logs_actor_user_id_created_at_idx" ON "admin_audit_logs"("actor_user_id", "created_at");

-- CreateIndex
CREATE INDEX "admin_audit_logs_target_type_target_ref_created_at_idx" ON "admin_audit_logs"("target_type", "target_ref", "created_at");

-- CreateIndex
CREATE INDEX "admin_audit_logs_created_at_idx" ON "admin_audit_logs"("created_at");

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_university_id_fkey" FOREIGN KEY ("university_id") REFERENCES "universities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "settings" ADD CONSTRAINT "settings_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recovery_codes" ADD CONSTRAINT "recovery_codes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "departments" ADD CONSTRAINT "departments_university_id_fkey" FOREIGN KEY ("university_id") REFERENCES "universities"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_interests" ADD CONSTRAINT "user_interests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_interests" ADD CONSTRAINT "user_interests_interest_id_fkey" FOREIGN KEY ("interest_id") REFERENCES "interests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_hobbies" ADD CONSTRAINT "user_hobbies_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_hobbies" ADD CONSTRAINT "user_hobbies_hobby_id_fkey" FOREIGN KEY ("hobby_id") REFERENCES "hobbies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "friend_requests" ADD CONSTRAINT "friend_requests_sender_id_fkey" FOREIGN KEY ("sender_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "friend_requests" ADD CONSTRAINT "friend_requests_receiver_id_fkey" FOREIGN KEY ("receiver_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "friendships" ADD CONSTRAINT "friendships_user_one_id_fkey" FOREIGN KEY ("user_one_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "friendships" ADD CONSTRAINT "friendships_user_two_id_fkey" FOREIGN KEY ("user_two_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blocks" ADD CONSTRAINT "blocks_blocker_id_fkey" FOREIGN KEY ("blocker_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "blocks" ADD CONSTRAINT "blocks_blocked_id_fkey" FOREIGN KEY ("blocked_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_user_one_id_fkey" FOREIGN KEY ("user_one_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_user_two_id_fkey" FOREIGN KEY ("user_two_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversation_participants" ADD CONSTRAINT "conversation_participants_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversation_participants" ADD CONSTRAINT "conversation_participants_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_sender_id_fkey" FOREIGN KEY ("sender_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "read_cursors" ADD CONSTRAINT "read_cursors_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "read_cursors" ADD CONSTRAINT "read_cursors_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "read_cursors" ADD CONSTRAINT "read_cursors_last_read_message_id_fkey" FOREIGN KEY ("last_read_message_id") REFERENCES "messages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reports" ADD CONSTRAINT "reports_reporter_user_id_fkey" FOREIGN KEY ("reporter_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reports" ADD CONSTRAINT "reports_target_user_id_fkey" FOREIGN KEY ("target_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reports" ADD CONSTRAINT "reports_reviewed_by_user_id_fkey" FOREIGN KEY ("reviewed_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_report_id_fkey" FOREIGN KEY ("report_id") REFERENCES "reports"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "moderation_events" ADD CONSTRAINT "moderation_events_target_user_id_fkey" FOREIGN KEY ("target_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "moderation_events" ADD CONSTRAINT "moderation_events_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "moderation_events" ADD CONSTRAINT "moderation_events_penalty_id_fkey" FOREIGN KEY ("penalty_id") REFERENCES "penalties"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "penalties" ADD CONSTRAINT "penalties_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "penalties" ADD CONSTRAINT "penalties_lifted_by_user_id_fkey" FOREIGN KEY ("lifted_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appeals" ADD CONSTRAINT "appeals_penalty_id_fkey" FOREIGN KEY ("penalty_id") REFERENCES "penalties"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appeals" ADD CONSTRAINT "appeals_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appeals" ADD CONSTRAINT "appeals_reviewed_by_user_id_fkey" FOREIGN KEY ("reviewed_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_reviewed_by_user_id_fkey" FOREIGN KEY ("reviewed_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "game_participants" ADD CONSTRAINT "game_participants_game_result_id_fkey" FOREIGN KEY ("game_result_id") REFERENCES "game_results"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "game_participants" ADD CONSTRAINT "game_participants_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "match_history" ADD CONSTRAINT "match_history_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "match_history" ADD CONSTRAINT "match_history_game_result_id_fkey" FOREIGN KEY ("game_result_id") REFERENCES "game_results"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_audit_logs" ADD CONSTRAINT "admin_audit_logs_actor_user_id_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Phase 02 custom SQL: check constraints and the append-only audit trigger.
-- Prisma does not model these; they are part of this migration and are
-- replayed identically on every database (dev, test, production).
-- ---------------------------------------------------------------------------

-- users: identity formats and the single-owner slot
ALTER TABLE "users" ADD CONSTRAINT "users_tag_format_check" CHECK ("tag" ~ '^[A-Z0-9]{4}$');
ALTER TABLE "users" ADD CONSTRAINT "users_nickname_length_check" CHECK (char_length(btrim("nickname")) BETWEEN 2 AND 20);
ALTER TABLE "users" ADD CONSTRAINT "users_nickname_lookup_check" CHECK (char_length("nickname_lookup") BETWEEN 1 AND 40);
ALTER TABLE "users" ADD CONSTRAINT "users_owner_slot_check" CHECK ((("role" = 'OWNER') = ("owner_slot" IS TRUE)));

ALTER TABLE "profiles" ADD CONSTRAINT "profiles_avatar_key_check" CHECK ("avatar_key" ~ '^av-(0[1-9]|1[0-6])$');
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_bio_length_check" CHECK ("bio" IS NULL OR char_length("bio") <= 300);

ALTER TABLE "settings" ADD CONSTRAINT "settings_theme_check" CHECK ("theme" IN ('CRIMSON_NIGHT', 'SAKURA_PINK', 'MONOCHROME', 'PURE_LIGHT'));
ALTER TABLE "settings" ADD CONSTRAINT "settings_collection_check" CHECK ("profile_collection" IN ('CRIMSON_SAMURAI', 'SAKURA_CASSETTE'));

-- friend requests: no self-links, canonical pair key, one PENDING row per pair
ALTER TABLE "friend_requests" ADD CONSTRAINT "friend_requests_no_self_check" CHECK ("sender_id" <> "receiver_id");
ALTER TABLE "friend_requests" ADD CONSTRAINT "friend_requests_pair_key_check" CHECK ("pair_key" = LEAST("sender_id"::text, "receiver_id"::text) || ':' || GREATEST("sender_id"::text, "receiver_id"::text));
ALTER TABLE "friend_requests" ADD CONSTRAINT "friend_requests_pending_slot_check" CHECK ((("status" = 'PENDING') = ("pending_key" IS NOT NULL)) AND ("pending_key" IS NULL OR "pending_key" = "pair_key"));
ALTER TABLE "friend_requests" ADD CONSTRAINT "friend_requests_responded_at_check" CHECK (("status" = 'PENDING') = ("responded_at" IS NULL));

-- friendships: one row per unordered pair, user_one_id < user_two_id
ALTER TABLE "friendships" ADD CONSTRAINT "friendships_order_check" CHECK ("user_one_id"::text < "user_two_id"::text);
ALTER TABLE "friendships" ADD CONSTRAINT "friendships_pair_key_check" CHECK ("pair_key" = "user_one_id"::text || ':' || "user_two_id"::text);

-- blocks: no self-blocks
ALTER TABLE "blocks" ADD CONSTRAINT "blocks_no_self_check" CHECK ("blocker_id" <> "blocked_id");

ALTER TABLE "departments" ADD CONSTRAINT "departments_slug_check" CHECK ("slug" ~ '^[a-z0-9][a-z0-9-]{0,95}$');

-- conversations: DIRECT has both members and a canonical pair key; GROUP has a title
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_direct_check" CHECK (
  ("kind" = 'DIRECT') = ("pair_key" IS NOT NULL AND "user_one_id" IS NOT NULL AND "user_two_id" IS NOT NULL)
);
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_pair_key_check" CHECK (
  "pair_key" IS NULL OR (
    "user_one_id"::text < "user_two_id"::text
    AND "pair_key" = "user_one_id"::text || ':' || "user_two_id"::text
  )
);
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_group_title_check" CHECK ("kind" = 'DIRECT' OR char_length(btrim(coalesce("title", ''))) BETWEEN 1 AND 80);

ALTER TABLE "messages" ADD CONSTRAINT "messages_body_check" CHECK (char_length(btrim("body")) BETWEEN 1 AND 2000);
ALTER TABLE "messages" ADD CONSTRAINT "messages_sender_kind_check" CHECK ("kind" = 'SYSTEM' OR "sender_id" IS NOT NULL);
ALTER TABLE "messages" ADD CONSTRAINT "messages_client_id_kind_check" CHECK ("client_message_id" IS NULL OR "kind" = 'TEXT');

ALTER TABLE "read_cursors" ADD CONSTRAINT "read_cursors_message_check" CHECK ("last_read_message_id" IS NULL OR "last_read_message_id" IS NOT NULL);

ALTER TABLE "notifications" ADD CONSTRAINT "notifications_title_check" CHECK (char_length(btrim("title")) BETWEEN 1 AND 120);
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_expiry_check" CHECK ("expires_at" IS NULL OR "expires_at" > "created_at");

-- reports and evidence
ALTER TABLE "reports" ADD CONSTRAINT "reports_description_check" CHECK (char_length(btrim("description")) BETWEEN 1 AND 2000);
ALTER TABLE "reports" ADD CONSTRAINT "reports_target_check" CHECK (
  ("target_type" = 'MEMBER' AND "target_user_id" IS NOT NULL)
  OR ("target_type" = 'GUEST' AND "target_guest_ref" IS NOT NULL)
  OR ("target_type" = 'MESSAGE' AND "target_user_id" IS NOT NULL)
);
ALTER TABLE "reports" ADD CONSTRAINT "reports_target_ref_check" CHECK (char_length(btrim("target_ref")) BETWEEN 1 AND 128);
ALTER TABLE "reports" ADD CONSTRAINT "reports_guest_ref_check" CHECK (
  ("reporter_guest_ref" IS NULL OR "reporter_guest_ref" ~ '^[A-Za-z0-9_-]{16,64}$')
  AND ("target_guest_ref" IS NULL OR "target_guest_ref" ~ '^[A-Za-z0-9_-]{16,64}$')
);
ALTER TABLE "reports" ADD CONSTRAINT "reports_review_check" CHECK (
  "status" = 'PENDING' OR "reviewed_at" IS NOT NULL
);
ALTER TABLE "reports" ADD CONSTRAINT "reports_resolved_check" CHECK (
  ("status" IN ('RESOLVED', 'DISMISSED')) = ("resolved_at" IS NOT NULL)
);
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_content_check" CHECK (char_length(btrim("content")) BETWEEN 1 AND 4000);

-- moderation
ALTER TABLE "moderation_events" ADD CONSTRAINT "moderation_events_principal_check" CHECK ("target_user_id" IS NOT NULL OR "guest_ref" IS NOT NULL);
ALTER TABLE "moderation_events" ADD CONSTRAINT "moderation_events_lifelines_check" CHECK (
  ("lifelines_before" IS NULL OR "lifelines_before" BETWEEN 0 AND 4)
  AND ("lifelines_after" IS NULL OR "lifelines_after" BETWEEN 0 AND 4)
  AND ("lifelines_before" IS NULL OR "lifelines_after" IS NULL OR "lifelines_after" <= "lifelines_before")
);
ALTER TABLE "moderation_events" ADD CONSTRAINT "moderation_events_guest_ref_check" CHECK ("guest_ref" IS NULL OR "guest_ref" ~ '^[A-Za-z0-9_-]{16,64}$');

ALTER TABLE "penalties" ADD CONSTRAINT "penalties_principal_check" CHECK (("user_id" IS NOT NULL) <> ("guest_ref" IS NOT NULL));
ALTER TABLE "penalties" ADD CONSTRAINT "penalties_window_check" CHECK ("expires_at" > "starts_at");
ALTER TABLE "penalties" ADD CONSTRAINT "penalties_lift_check" CHECK ("lifted_at" IS NULL OR "lifted_at" >= "starts_at");
ALTER TABLE "penalties" ADD CONSTRAINT "penalties_reason_check" CHECK (char_length(btrim("reason")) BETWEEN 1 AND 200);
ALTER TABLE "penalties" ADD CONSTRAINT "penalties_guest_ref_check" CHECK ("guest_ref" IS NULL OR "guest_ref" ~ '^[A-Za-z0-9_-]{16,64}$');

ALTER TABLE "appeals" ADD CONSTRAINT "appeals_principal_check" CHECK ("user_id" IS NOT NULL OR "guest_ref" IS NOT NULL);
ALTER TABLE "appeals" ADD CONSTRAINT "appeals_message_check" CHECK (char_length(btrim("message")) BETWEEN 1 AND 2000);
ALTER TABLE "appeals" ADD CONSTRAINT "appeals_review_check" CHECK ("status" IN ('OPEN', 'DENIED') OR "reviewed_at" IS NOT NULL);

ALTER TABLE "feedback" ADD CONSTRAINT "feedback_body_check" CHECK (char_length(btrim("body")) BETWEEN 1 AND 4000);
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_rating_check" CHECK ("rating" IS NULL OR "rating" BETWEEN 1 AND 5);
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_nickname_check" CHECK ("nickname" IS NULL OR char_length(btrim("nickname")) BETWEEN 1 AND 40);
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_archived_check" CHECK ("status" <> 'ARCHIVED' OR "archived_at" IS NOT NULL);
ALTER TABLE "feedback" ADD CONSTRAINT "feedback_guest_ref_check" CHECK ("guest_ref" IS NULL OR "guest_ref" ~ '^[A-Za-z0-9_-]{16,64}$');

-- games: Chess is exactly two players; Ludo is two or four
ALTER TABLE "game_results" ADD CONSTRAINT "game_results_players_check" CHECK (
  ("game_type" = 'CHESS' AND "player_count" = 2) OR ("game_type" = 'LUDO' AND "player_count" IN (2, 4))
);
ALTER TABLE "game_results" ADD CONSTRAINT "game_results_window_check" CHECK ("started_at" IS NULL OR "ended_at" >= "started_at");
ALTER TABLE "game_participants" ADD CONSTRAINT "game_participants_seat_check" CHECK ("seat" BETWEEN 0 AND 3);
ALTER TABLE "game_participants" ADD CONSTRAINT "game_participants_rank_check" CHECK ("rank" IS NULL OR "rank" BETWEEN 1 AND 4);
ALTER TABLE "match_history" ADD CONSTRAINT "match_history_players_check" CHECK ("player_count" IN (2, 4));

-- analytics and audit
ALTER TABLE "analytics_buckets" ADD CONSTRAINT "analytics_buckets_metric_check" CHECK (char_length(btrim("metric")) BETWEEN 1 AND 48);
ALTER TABLE "analytics_buckets" ADD CONSTRAINT "analytics_buckets_value_check" CHECK ("value" >= 0);
ALTER TABLE "admin_audit_logs" ADD CONSTRAINT "admin_audit_logs_action_check" CHECK (char_length(btrim("action")) BETWEEN 1 AND 64);
ALTER TABLE "admin_audit_logs" ADD CONSTRAINT "admin_audit_logs_reason_check" CHECK ("reason" IS NULL OR char_length(btrim("reason")) BETWEEN 1 AND 500);

-- admin_audit_logs is append-only: UPDATE and DELETE are rejected by the database.
CREATE OR REPLACE FUNCTION "gc_admin_audit_logs_append_only"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'admin_audit_logs is append-only: % is not allowed', TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "admin_audit_logs_append_only"
  BEFORE UPDATE OR DELETE ON "admin_audit_logs"
  FOR EACH ROW EXECUTE FUNCTION "gc_admin_audit_logs_append_only"();
