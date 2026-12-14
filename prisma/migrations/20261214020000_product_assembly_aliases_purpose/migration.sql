-- "може в картці товару зробити можливість вносити слова як називаємо і для
-- чого та чи інша деталь чи виріб щоб він розумів" (2026-12-14).
--
-- The case that prompted it, from the real catalogue: the team says
-- "короб", the catalogue says "U-Blech" — so searching for the word
-- everybody actually uses returned nothing, and the Telegram assistant
-- answered "не знаю" about seven products that exist and have stock.
--
-- Plain nullable TEXT on two EXISTING tables: no new model, so the
-- TENANT_SCOPED_MODELS registry needs no entry, and both tables already
-- carry their tenant_isolation policy and app_service grants from earlier
-- migrations — adding a column inherits both. Nothing to backfill: an
-- empty alias list is the honest starting state, and inventing synonyms
-- would be worse than leaving the field blank.
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "aliases" TEXT;
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "purpose" TEXT;

ALTER TABLE "assemblies" ADD COLUMN IF NOT EXISTS "aliases" TEXT;
ALTER TABLE "assemblies" ADD COLUMN IF NOT EXISTS "purpose" TEXT;
