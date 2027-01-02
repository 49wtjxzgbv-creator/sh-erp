-- Links every VOID-compensation payroll entry to the entry it cancels
-- (2027-01-02 — "коли анульовував то нарахування не анулювались а все
-- просто додається працівнику").
--
-- `ProductionExecutionsService#void_` always created the compensating
-- row but never set `voidsEntryId`. For piecework that was harmless —
-- the compensation carries `productionOrderId` and every order-scoped
-- query finds it by that. GENERAL work has no batch and no order on the
-- row: it is matched through sourceAllocation → execution → workTaskId,
-- and a compensation has no sourceAllocation (that column is @unique and
-- the original owns it). So the minus rows sat in the ledger, invisible
-- to «Зведення за співробітниками», and three confirmations of
-- «Зачистка,грунтовка,фарбування лап» читались як 120 € замість 40 €.
--
-- The code fix handles every future void. This links the 181 rows written
-- before it — 7 of them general work, the rest piecework (already
-- counted correctly, linked here for consistency and so HR stops
-- offering «Скасувати» on an entry that was already cancelled).
--
-- Run as the SUPERUSER: `payroll_entries` is append-only by grant
-- (app_service has SELECT+INSERT only), so the application cannot do
-- this. Nothing about any AMOUNT changes — only the link between two rows
-- that already exist.
--
-- The match is unambiguous: an execution has at most one allocation per
-- employee (@@unique([executionId, employeeId])) and is voided at most
-- once, so each compensation maps to exactly one original.
\set ON_ERROR_STOP on
BEGIN;

\echo '-- before: скільки компенсацій без звязку'
SELECT count(*) FILTER (WHERE "productionOrderId" IS NULL) AS "загальна робота",
       count(*)                                            AS "усього"
  FROM payroll_entries
 WHERE comment LIKE 'VOID compensation for execution%' AND "voidsEntryId" IS NULL;

\echo '-- перевірка однозначності: кожна компенсація має рівно один оригінал'
WITH pairs AS (
  SELECT c.id AS comp_id, count(o.id) AS originals
    FROM payroll_entries c
    JOIN production_executions x
      ON c.comment LIKE 'VOID compensation for execution ' || x.id || '%'
    JOIN production_execution_allocations al
      ON al."executionId" = x.id AND al."employeeId" = c."employeeId"
    LEFT JOIN payroll_entries o
      ON o."sourceAllocationId" = al.id AND o.amount = -c.amount
   WHERE c."voidsEntryId" IS NULL AND c.comment LIKE 'VOID compensation for execution%'
   GROUP BY c.id
)
SELECT originals AS "оригіналів на компенсацію", count(*) AS "таких компенсацій"
  FROM pairs GROUP BY originals ORDER BY originals;

\echo '-- link'
UPDATE payroll_entries c
   SET "voidsEntryId" = o.id
  FROM production_executions x
  JOIN production_execution_allocations al ON al."executionId" = x.id
  JOIN payroll_entries o ON o."sourceAllocationId" = al.id
 WHERE c."voidsEntryId" IS NULL
   AND c.comment LIKE 'VOID compensation for execution ' || x.id || '%'
   AND al."employeeId" = c."employeeId"
   AND o.amount = -c.amount;

\echo '-- after: має лишитись 0'
SELECT count(*) AS "без звязку"
  FROM payroll_entries
 WHERE comment LIKE 'VOID compensation for execution%' AND "voidsEntryId" IS NULL;

\echo ''
\echo '-- контроль: Касап Олег по «Зачистка,грунтовка,фарбування лап» має вийти 40 --'
SELECT sum(pe.amount) AS "разом"
  FROM payroll_entries pe
 WHERE pe."employeeId" = (SELECT id FROM employees WHERE "fullName" = 'Касап Олег')
   AND (pe.comment LIKE '%e83aba9c%' OR pe.comment LIKE '%ce1eaed0%' OR pe.comment LIKE '%08f664b8%');

COMMIT;
