-- Phase 22 (P22.01): confirmed account deletion.
--
-- 1. Moderation history outlives a deleted account with the link cleared
--    (`target_user_id = NULL`, `ON DELETE SET NULL`). The Phase 02 check
--    required either a member or a guest reference on every event, which made
--    deleting a moderated member impossible; an event may now have neither
--    when the member chose account deletion. The guest-reference format check
--    ("moderation_events_guest_ref_check") stays in place.
ALTER TABLE "moderation_events" DROP CONSTRAINT "moderation_events_principal_check";

-- 2. A member's own appeals carry their written message and are removed with
--    the account (`ON DELETE CASCADE`) instead of surviving unlinked (which
--    the principal check would reject). Appeals filed as a guest stay.
ALTER TABLE "appeals" DROP CONSTRAINT "appeals_user_id_fkey";
ALTER TABLE "appeals" ADD CONSTRAINT "appeals_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
