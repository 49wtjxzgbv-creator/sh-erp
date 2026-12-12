-- Two-step picking (2026-12-12 — "він передивиться, можливо редагує якусь
-- кількість, збере на складі що видати, і після того аж як сам підтвердить
-- списання воно спишеться зі складу").
--
-- The first cut of this feature wrote stock off on every submit, which
-- made "save my progress" and "hand it over" the same irreversible act.
-- `pickedQty` is the storekeeper's working copy — editable, saved as often
-- as they like, and completely free of any warehouse effect until they
-- confirm. Only confirming moves it into `issuedQty` and posts the
-- movement.
--
-- Additive: one column with a default, one new enum value. Existing rows
-- are unaffected.

ALTER TABLE "material_issue_request_lines" ADD COLUMN "pickedQty" DECIMAL(14,3) NOT NULL DEFAULT 0;

ALTER TYPE "MaterialIssueRequestStatus" ADD VALUE IF NOT EXISTS 'PICKING' AFTER 'NEW';
