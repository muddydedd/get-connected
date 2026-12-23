-- Phase 03 (P03.04): custom majors may be written in Bangla, so the department
-- slug must accept Unicode letters and combining marks. The Phase 02 check only
-- allowed ASCII [a-z0-9-]; the replacement still forbids whitespace, control
-- characters, uppercase ASCII and leading/trailing dashes, and keeps the bound.
ALTER TABLE "departments" DROP CONSTRAINT "departments_slug_check";

ALTER TABLE "departments" ADD CONSTRAINT "departments_slug_check" CHECK (
  char_length("slug") BETWEEN 1 AND 96
  AND "slug" !~ '[[:space:][:cntrl:]]'
  AND "slug" !~ '[A-Z]'
  AND left("slug", 1) <> '-'
  AND right("slug", 1) <> '-'
);
