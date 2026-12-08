/**
 * Backfill for the real bug fixed in production-executions.service.ts
 * (2026-09-20, "void_() negates unitsProduced too, not just amount"): every
 * VOID-compensation PayrollEntry ever created before that fix left
 * `unitsProduced` null instead of negating the original execution's units,
 * so any report summing PayrollEntry.unitsProduced per employee/article
 * (getPayrollSummaryReport, getOrderPayrollByEmployee, etc.) double-counted
 * units for every voided-then-replaced execution — surfaced at scale by a
 * bulk labor-rate recalculation, but the same bug affects ANY historical
 * manual "Скасувати" click too (found 1 pre-existing one alongside the 125
 * from that recalculation).
 *
 * For every PayrollEntry whose comment matches "VOID compensation for
 * execution <uuid>..." and has `unitsProduced IS NULL`: extracts the
 * execution id from the comment (the only link back — these compensation
 * rows deliberately never set sourceAllocationId, see void_()'s own
 * comment), finds that SAME employee's original entry for that execution
 * (via ProductionExecutionAllocation -> sourceAllocationId), and adds a
 * NEW units-only correcting PayrollEntry (amount: 0, unitsProduced:
 * -original) — never edits the existing compensation row in place
 * (immutable ledger, same as everywhere else in this module).
 *
 * DRY_RUN by default (prints exactly what would happen, no writes).
 * APPLY=1 writes. Loops every company via the same RLS-activation pattern
 * as the other one-off scripts in this directory.
 */
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';

const APPLY = process.env.APPLY === '1';
const EXEC_ID_RE = /^VOID compensation for execution ([0-9a-f-]{36})/;

async function main() {
  const prisma = new PrismaClient();
  try {
    const companies = await prisma.company.findMany({ select: { id: true, name: true } });

    let totalFixed = 0;
    let totalUnresolved = 0;

    for (const company of companies) {
      await prisma.$transaction(
        async (tx) => {
          await tx.$executeRawUnsafe(`SET LOCAL app.current_company_id = '${company.id}'`);

          const broken = await tx.payrollEntry.findMany({
            where: { comment: { startsWith: 'VOID compensation for execution ' }, unitsProduced: null },
            select: { id: true, employeeId: true, comment: true, createdById: true, entryDate: true, productionOrderId: true },
          });
          if (broken.length === 0) return;

          console.log(`=== ${company.name} (${company.id}) — ${broken.length} compensation entr${broken.length === 1 ? 'y' : 'ies'} missing unitsProduced ===`);

          for (const entry of broken) {
            const match = entry.comment ? EXEC_ID_RE.exec(entry.comment) : null;
            if (!match) {
              console.log(`  UNRESOLVED ${entry.id}: comment doesn't match the expected pattern — ${entry.comment}`);
              totalUnresolved++;
              continue;
            }
            const executionId = match[1];

            const allocation = await tx.productionExecutionAllocation.findUnique({
              where: { executionId_employeeId: { executionId, employeeId: entry.employeeId } },
            });
            if (!allocation) {
              console.log(`  UNRESOLVED ${entry.id}: no allocation found for execution ${executionId} / employee ${entry.employeeId}`);
              totalUnresolved++;
              continue;
            }
            const original = await tx.payrollEntry.findUnique({ where: { sourceAllocationId: allocation.id } });
            if (!original || original.unitsProduced == null) {
              // Nothing to negate — the original never had units either (e.g. GENERAL work), so this entry was never actually wrong.
              continue;
            }

            const unitsToNegate = -Number(original.unitsProduced);
            console.log(`  ${entry.id} (execution ${executionId}, employee ${entry.employeeId}): unitsProduced -> ${unitsToNegate}`);

            if (APPLY) {
              await tx.payrollEntry.create({
                data: {
                  companyId: company.id,
                  employeeId: entry.employeeId,
                  type: 'PIECEWORK',
                  productionOrderId: entry.productionOrderId ?? undefined,
                  unitsProduced: unitsToNegate,
                  amount: 0,
                  entryDate: entry.entryDate,
                  comment: `Виправлення кількості виробів для компенсації ${entry.id} (execution ${executionId}) — void_() раніше не скасовував unitsProduced`,
                  createdById: entry.createdById,
                } as any,
              });
            }
            totalFixed++;
          }
        },
        { timeout: 60000 },
      );
    }

    console.log(`\n=== ${APPLY ? 'APPLIED' : 'DRY RUN'} ===`);
    console.log(`Correcting entries ${APPLY ? 'created' : 'that would be created'}: ${totalFixed}`);
    if (totalUnresolved > 0) console.log(`UNRESOLVED (needs a manual look): ${totalUnresolved}`);
    if (!APPLY) console.log('\nDRY RUN — re-run with APPLY=1 to write.');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
