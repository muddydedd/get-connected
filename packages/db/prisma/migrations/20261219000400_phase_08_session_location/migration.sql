-- Phase 08 (P08.04)
-- * optional coarse location label for the active-session list. Filled only by
--   a trusted server-side lookup at sign-in; NULL when the deployment has no
--   geo-IP resolver, and the client then shows the time alone.

ALTER TABLE "sessions" ADD COLUMN "location_label" VARCHAR(80);
