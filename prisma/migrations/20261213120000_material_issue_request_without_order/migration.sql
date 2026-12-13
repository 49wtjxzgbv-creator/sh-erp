-- Заявка в цех без замовлення (2026-12-13 — "щоб адміністратор міг
-- відправляти заявку комірнику не тільки з замовлень а й просто
-- вибираючи те що потрібно").
--
-- Only the NOT NULL goes away. Every existing row keeps its order, the
-- composite foreign key keeps protecting the ones that have one, and a
-- row with a NULL customerOrderId simply does not participate in that
-- FK (Postgres skips a composite FK when any of its columns is NULL —
-- which here is exactly the intent: no order, no reference to check).
ALTER TABLE "material_issue_requests" ALTER COLUMN "customerOrderId" DROP NOT NULL;
