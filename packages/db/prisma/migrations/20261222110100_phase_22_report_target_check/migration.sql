-- Phase 22 (P22.01): a report against a member or a message outlives the
-- deleted account. `reports.target_user_id` is cleared by `ON DELETE SET
-- NULL` while `target_type` and `target_ref` (the opaque public reference at
-- report time) stay for the owner's evidence trail. The Phase 02 check
-- required a non-null target user for MEMBER/MESSAGE reports, which blocked
-- account deletion whenever such a report existed. Guest reports still require
-- their guest reference.
ALTER TABLE "reports" DROP CONSTRAINT "reports_target_check";
ALTER TABLE "reports" ADD CONSTRAINT "reports_target_check" CHECK (
  ("target_type" IN ('MEMBER', 'MESSAGE'))
  OR ("target_type" = 'GUEST' AND "target_guest_ref" IS NOT NULL)
);
