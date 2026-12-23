-- Phase 16 (P16.01-P16.05)
-- * Notifications gain a recipient-bound dedupe key so repeated events (retry,
--   duplicate accept, re-emitted invite) can never create a second row.
-- * Friend-room invitations live in two new tables: one `room_invites` row per
--   invitation (duo: 1 seat, squad: 3 seats -> exactly 2 or 4 consenting
--   participants) and one `room_invite_seats` row per invited friend, so every
--   acceptance is recorded durably and all seats can be reserved atomically
--   when the last friend accepts.
-- * Direct messages, conversations and read cursors already exist from
--   Phase 02; nothing is added to those tables.

ALTER TABLE "notifications" ADD COLUMN "dedupe_key" VARCHAR(160);
CREATE UNIQUE INDEX "notifications_dedupe_key_key" ON "notifications"("dedupe_key");
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_dedupe_key_check"
  CHECK ("dedupe_key" IS NULL OR char_length(btrim("dedupe_key")) BETWEEN 8 AND 160);

CREATE TYPE "RoomInviteStatus" AS ENUM ('PENDING', 'COMPLETED', 'DECLINED', 'CANCELLED', 'EXPIRED');
CREATE TYPE "RoomInviteIntent" AS ENUM ('ROOM', 'GAME');
CREATE TYPE "RoomInviteSeatStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DECLINED');

CREATE TABLE "room_invites" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "public_ref" UUID NOT NULL DEFAULT gen_random_uuid(),
    "inviter_id" UUID NOT NULL,
    "room_type" VARCHAR(8) NOT NULL,
    "intent" "RoomInviteIntent" NOT NULL DEFAULT 'ROOM',
    "game_type" VARCHAR(16),
    "status" "RoomInviteStatus" NOT NULL DEFAULT 'PENDING',
    "pending_key" VARCHAR(64),
    "conversation_ref" UUID,
    "room_id" VARCHAR(64),
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "resolved_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "room_invites_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "room_invites_room_type_check" CHECK ("room_type" IN ('duo', 'squad')),
    CONSTRAINT "room_invites_intent_check" CHECK (
        ("intent" = 'ROOM' AND "game_type" IS NULL)
        OR ("intent" = 'GAME' AND "game_type" IN ('LUDO', 'CHESS'))
    ),
    CONSTRAINT "room_invites_pending_key_check" CHECK (
        ("status" = 'PENDING' AND "pending_key" = "inviter_id"::text)
        OR ("status" <> 'PENDING' AND "pending_key" IS NULL)
    ),
    CONSTRAINT "room_invites_room_id_check" CHECK ("room_id" IS NULL OR char_length("room_id") BETWEEN 8 AND 64)
);

CREATE UNIQUE INDEX "room_invites_public_ref_key" ON "room_invites"("public_ref");
CREATE UNIQUE INDEX "room_invites_pending_key_key" ON "room_invites"("pending_key");
CREATE INDEX "room_invites_inviter_id_status_idx" ON "room_invites"("inviter_id", "status");
CREATE INDEX "room_invites_status_expires_at_idx" ON "room_invites"("status", "expires_at");

ALTER TABLE "room_invites" ADD CONSTRAINT "room_invites_inviter_id_fkey"
    FOREIGN KEY ("inviter_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "room_invite_seats" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "invite_id" UUID NOT NULL,
    "invitee_id" UUID NOT NULL,
    "status" "RoomInviteSeatStatus" NOT NULL DEFAULT 'PENDING',
    "responded_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "room_invite_seats_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "room_invite_seats_self_check" CHECK (char_length("invitee_id"::text) > 0),
    CONSTRAINT "room_invite_seats_responded_check" CHECK (
        ("status" = 'PENDING' AND "responded_at" IS NULL)
        OR ("status" <> 'PENDING' AND "responded_at" IS NOT NULL)
    )
);

CREATE UNIQUE INDEX "room_invite_seats_invite_id_invitee_id_key" ON "room_invite_seats"("invite_id", "invitee_id");
CREATE INDEX "room_invite_seats_invitee_id_status_idx" ON "room_invite_seats"("invitee_id", "status");

ALTER TABLE "room_invite_seats" ADD CONSTRAINT "room_invite_seats_invite_id_fkey"
    FOREIGN KEY ("invite_id") REFERENCES "room_invites"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "room_invite_seats" ADD CONSTRAINT "room_invite_seats_invitee_id_fkey"
    FOREIGN KEY ("invitee_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
