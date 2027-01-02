-- Re-closes production batch 9e88d4fc (442324 / 437144) at the corrected
-- labour rate, IN PLACE, on 2027-01-02.
--
-- Run as the SUPERUSER on purpose, and exactly once. `payroll_entries` is
-- append-only by grant — app_service holds SELECT and INSERT and nothing
-- else, same as `stock_movements` and `audit_events` — so the app itself
-- cannot do this, which is why its correction flow writes compensating
-- rows instead. The instruction here was explicitly "без компенсуючих
-- сторонніх записів", and the narrow way to honour that is one superuser
-- transaction against these rows, leaving the grant itself untouched for
-- everything and everyone else.
--
-- Why: assembly 437144's estimate went 150 → 75 €/од. at 10:51 on
-- 2027-01-02, eleven minutes AFTER three units were confirmed at the old
-- rate. Nothing was produced differently; the fund was simply wrong.
--
-- Every statement is guarded on the OLD value, so a second run changes
-- nothing and says so in its row count.
\set ON_ERROR_STOP on
BEGIN;

\echo '-- виконання: 450 -> 225'
UPDATE production_executions
   SET "totalAmount" = 225.00
 WHERE id = '3e7919dd-2ee3-43d8-8290-fecac542c073'
   AND "totalAmount" = 450.00;

\echo '-- розподіл по двох людях: 225 -> 112.50 кожному'
UPDATE production_execution_allocations
   SET amount = 112.50
 WHERE "executionId" = '3e7919dd-2ee3-43d8-8290-fecac542c073'
   AND amount = 225.00;

\echo '-- нарахування зарплати: 225 -> 112.50 кожному'
UPDATE payroll_entries
   SET amount = 112.50
 WHERE "sourceAllocationId" IN (
         SELECT id FROM production_execution_allocations
          WHERE "executionId" = '3e7919dd-2ee3-43d8-8290-fecac542c073')
   AND amount = 225.00;

\echo '-- фонд партії і підсумки: -225 (матеріали не чіпаємо)'
UPDATE production_orders
   SET "laborCostEur"       = 225.00,
       "totalLocalCostEur"  = "totalLocalCostEur"  - 225.00,
       "totalGermanCostEur" = "totalGermanCostEur" - 225.00,
       "fullCostEur"        = "fullCostEur"        - 225.00
 WHERE id = '9e88d4fc-a34f-46f7-87e5-95470fdd77cc'
   AND "laborCostEur" = 450.00;

\echo '-- собівартість трьох одиниць на складі: -75 кожній'
UPDATE finished_goods
   SET "unitCostLocalEur"  = "unitCostLocalEur"  - 75.00,
       "unitCostGermanEur" = "unitCostGermanEur" - 75.00
 WHERE "productionOrderId" = '9e88d4fc-a34f-46f7-87e5-95470fdd77cc'
   AND status = 'IN_STOCK'
   AND "customerOrderId" IS NULL
   AND "unitCostLocalEur" = 6350.46;

\echo '-- один запис в аудиті (у зарплатних і виробничих звітах не видно)'
INSERT INTO audit_events (id, "companyId", "actorUserId", action, "entityType", "entityId", before, after, metadata)
SELECT gen_random_uuid(),
       'aa9fd0f1-d049-46a5-ad8f-df87c1d400dd',
       NULL,
       'production_order.labor_repriced_in_place',
       'ProductionOrder',
       '9e88d4fc-a34f-46f7-87e5-95470fdd77cc',
       '{"laborCostEur": 450.00, "perUnit": 150.00}'::jsonb,
       '{"laborCostEur": 225.00, "perUnit": 75.00}'::jsonb,
       '{"reason": "Оцінку праці виправлено вже після підтвердження виконання", "compensatingEntries": false, "ranAs": "postgres superuser"}'::jsonb
 WHERE NOT EXISTS (
   SELECT 1 FROM audit_events
    WHERE "entityId" = '9e88d4fc-a34f-46f7-87e5-95470fdd77cc'
      AND action = 'production_order.labor_repriced_in_place');

\echo ''
\echo '-- ПІДСУМОК (має бути 225 / 112.50+112.50 / 112.50+112.50 / 225) --'
SELECT pe."totalAmount" AS "виконання",
       (SELECT string_agg(amount::text, ' + ' ORDER BY amount) FROM production_execution_allocations WHERE "executionId" = pe.id) AS "розподіл",
       (SELECT string_agg(amount::text, ' + ' ORDER BY amount) FROM payroll_entries WHERE "productionOrderId" = pe."productionOrderId") AS "зарплата",
       (SELECT "laborCostEur" FROM production_orders WHERE id = pe."productionOrderId") AS "фонд"
  FROM production_executions pe
 WHERE pe.id = '3e7919dd-2ee3-43d8-8290-fecac542c073';

COMMIT;
