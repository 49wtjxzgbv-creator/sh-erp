/**
 * "Перерахуй всі зарплати зважаючи на оновлені ціни специфікацій" (2026-09-20
 * user request, explicitly confirmed to mean already-CONFIRMED/paid piecework
 * work). For every STARTED ProductionOrder (IN_PROGRESS/COMPLETED — its
 * labor fund is only ever frozen at start(), see ProductionOrdersService's
 * own "Cost freezing" comment) whose frozen `laborCostEur` no longer matches
 * what it would be at TODAY's Assembly.laborCostPerUnit rate:
 *
 *  1. Re-freezes the batch's own fund (laborCostEur + totalLocalCostEur/
 *     totalGermanCostEur by the same delta) to the current rate.
 *  2. For every CONFIRMED execution against that batch whose `performedAt`
 *     does NOT fall inside a CLOSED PayrollPeriod (Locked spec #13 — those
 *     are permanently off-limits, skipped and reported separately):
 *     void()s it (real compensating negative PayrollEntry, same as the
 *     "Скасувати" button), then create()s + confirm()s an identical
 *     replacement (same performedAt/qtyCompleted/method/allocationMode/
 *     allocations) against the NOW-updated fund, linked via supersedesId —
 *     the exact same void+replace shape ProductionExecutionsService#correct
 *     already uses for manual corrections. This preserves the immutable-
 *     ledger convention (PayrollEntry has no updatedAt/deletedAt by design
 *     — "a correction is a new entry, not an edit") instead of UPDATE-ing
 *     amounts in place, and gets every existing invariant (fund ceiling,
 *     qty ceiling, FinishedGood confirmation stamping, audit trail, closed-
 *     period gate) for free by going through the real service methods
 *     rather than reimplementing them.
 *
 * Calls the real NestJS services directly (`new X(...)`, no DI container —
 * they're plain classes with explicit constructor args) rather than
 * bootstrapping the whole app, wrapped in PrismaService#runInTenantTransaction
 * per order (the same RLS-activation mechanism TenantScopeInterceptor uses
 * per HTTP request) so `this.prisma.tenant` inside those services resolves
 * correctly.
 *
 * DRY_RUN by default (prints exactly what would happen, no writes).
 * APPLY=1 writes.
 */
import 'dotenv/config';
import 'reflect-metadata';
import { PrismaService } from '../src/prisma/prisma.service';
import { AuditService } from '../src/modules/audit/audit.service';
import { PayrollPeriodsService } from '../src/modules/hr/payroll-periods.service';
import { ProductionExecutionsService } from '../src/modules/production/production-executions.service';
import type { RequestUser } from '../src/common/decorators/current-user.decorator';

const APPLY = process.env.APPLY === '1';
// Optional scope-down for a small verification run before the real thing.
const ONLY_ORDER_ID = process.env.ONLY_ORDER_ID || null;

function isDateClosed(date: Date, closedPeriods: { periodStart: Date; periodEnd: Date }[]): boolean {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  return closedPeriods.some((p) => p.periodStart <= d && p.periodEnd >= d);
}

async function main() {
  const prisma = new PrismaService();
  await prisma.onModuleInit();
  const audit = new AuditService(prisma);
  const payrollPeriods = new PayrollPeriodsService(prisma, audit);
  const executionsService = new ProductionExecutionsService(prisma, audit, payrollPeriods);

  try {
    const companies = await prisma.company.findMany({ select: { id: true, name: true } });

    let totalOrders = 0;
    let totalCorrected = 0;
    let totalSkippedClosed = 0;
    let totalDelta = 0;
    const failures: string[] = [];

    for (const company of companies) {
      const orderIds = await prisma.runInTenantTransaction({ companyId: company.id, userId: company.id }, (tenantDb) =>
        tenantDb.productionOrder
          .findMany({ where: { status: { in: ['IN_PROGRESS', 'COMPLETED'] }, laborCostEur: { not: null } }, select: { id: true } })
          .then((rows) => rows.map((r) => r.id)),
      );
      if (orderIds.length === 0) continue;

      for (const orderId of orderIds) {
        if (ONLY_ORDER_ID && orderId !== ONLY_ORDER_ID) continue;
        try {
        await prisma.runInTenantTransaction({ companyId: company.id, userId: company.id }, async (tenantDb) => {
          const order = await tenantDb.productionOrder.findUnique({ where: { id: orderId } });
          if (!order) return;
          const assembly = await tenantDb.assembly.findUnique({
            where: { id: order.assemblyId },
            select: { id: true, name: true, article: true, laborCostPerUnit: true },
          });
          if (!assembly) return;

          const newLaborCostEur = Math.round(Number(assembly.laborCostPerUnit) * Number(order.unitsPlanned) * 100) / 100;
          const oldLaborCostEur = Number(order.laborCostEur);
          const fundDelta = newLaborCostEur - oldLaborCostEur;
          if (Math.abs(fundDelta) < 0.005) return;

          const confirmedExecutions = await tenantDb.productionExecution.findMany({
            where: { productionOrderId: order.id, status: 'CONFIRMED' },
            include: { allocations: true },
            orderBy: { performedAt: 'asc' },
          });

          const closedPeriods = await tenantDb.payrollPeriod.findMany({
            where: { status: 'CLOSED' },
            select: { periodStart: true, periodEnd: true },
          });
          const eligible = confirmedExecutions.filter((e) => !isDateClosed(e.performedAt, closedPeriods));
          const skipped = confirmedExecutions.length - eligible.length;

          console.log(
            `[${company.name}] ${assembly.article ?? ''} ${assembly.name} — order ${order.id}: ` +
              `laborCostEur ${oldLaborCostEur.toFixed(2)} -> ${newLaborCostEur.toFixed(2)} (Δ ${fundDelta >= 0 ? '+' : ''}${fundDelta.toFixed(2)}), ` +
              `${eligible.length} execution(s) to correct${skipped ? `, ${skipped} SKIPPED (closed payroll period)` : ''}`,
          );

          totalOrders++;
          totalDelta += fundDelta;
          totalSkippedClosed += skipped;

          if (!APPLY) return;

          await tenantDb.productionOrder.update({
            where: { id: order.id },
            data: {
              laborCostEur: newLaborCostEur,
              totalLocalCostEur: order.totalLocalCostEur != null ? Number(order.totalLocalCostEur) + fundDelta : undefined,
              totalGermanCostEur: order.totalGermanCostEur != null ? Number(order.totalGermanCostEur) + fundDelta : undefined,
            },
          });

          const noteSuffix = `оновлена ставка праці специфікації ${assembly.article ?? assembly.name} (${oldLaborCostEur.toFixed(2)} € -> ${newLaborCostEur.toFixed(2)} € за партію)`;

          // Two passes, not interleaved void-then-recreate per execution
          // (real bug hit live on the first multi-execution order): voiding
          // e1 and immediately confirming its replacement, while e2 is
          // STILL confirmed at its OLD (too-high, pre-shrink) amount,
          // temporarily overflows the NEW (smaller) fund — the ceiling
          // check sums every currently-CONFIRMED execution, and e2 hasn't
          // been corrected yet. Voiding every eligible execution FIRST
          // drops `confirmedAmount` down to just whatever's left untouched
          // (closed-period-locked executions only), so the second pass's
          // replacements can never overflow the new fund.
          const users = new Map<string, RequestUser>();
          function actorFor(execution: (typeof eligible)[number]): RequestUser {
            const actorId = execution.confirmedById ?? execution.recordedById;
            if (!users.has(actorId)) users.set(actorId, { userId: actorId, companyId: company.id, email: '', roleId: '' });
            return users.get(actorId)!;
          }

          for (const execution of eligible) {
            await executionsService.void_(actorFor(execution), execution.id, { note: `Автоматичний перерахунок — ${noteSuffix}` });
          }

          for (const execution of eligible) {
            const user = actorFor(execution);
            const draft = await executionsService.create(user, {
              productionOrderId: order.id,
              performedAt: execution.performedAt,
              qtyCompleted: execution.qtyCompleted != null ? Number(execution.qtyCompleted) : undefined,
              method: execution.method,
              teamId: execution.teamId ?? undefined,
              allocationMode: execution.allocationMode,
              allocations: execution.allocations.map((a) => ({
                employeeId: a.employeeId,
                percent: a.percent != null ? Number(a.percent) : undefined,
                hours: a.hours != null ? Number(a.hours) : undefined,
              })),
              note: `Перерахунок виконання ${execution.id} — ${noteSuffix}`,
            } as any);

            await executionsService.confirm(user, draft.id);
            await tenantDb.productionExecution.update({ where: { id: draft.id }, data: { supersedesId: execution.id } });

            totalCorrected++;
          }
        });
        } catch (err) {
          // One order's failure (e.g. cumulative round2 drift tripping the
          // fund-ceiling epsilon on an odd split) must not abort every
          // OTHER order already queued — the per-order transaction already
          // rolled back cleanly on its own, so this order is simply
          // untouched and needs a manual look afterward.
          const message = err instanceof Error ? err.message : String(err);
          console.error(`  FAILED order ${orderId}: ${message}`);
          failures.push(`${orderId}: ${message}`);
        }
      }
    }

    console.log(`\n=== ${APPLY ? 'APPLIED' : 'DRY RUN'} ===`);
    console.log(`Orders with a stale labor fund: ${totalOrders}`);
    console.log(`Total fund delta: ${totalDelta >= 0 ? '+' : ''}${totalDelta.toFixed(2)} EUR`);
    console.log(`Executions ${APPLY ? 'corrected' : 'that would be corrected'}: ${totalCorrected || '(see per-order lines above)'}`);
    console.log(`Executions skipped (locked in a closed payroll period): ${totalSkippedClosed}`);
    if (failures.length > 0) {
      console.log(`\nFAILED orders (left untouched, transaction rolled back — needs a manual look): ${failures.length}`);
      failures.forEach((f) => console.log(`  ${f}`));
    }
    if (!APPLY) console.log('\nDRY RUN — re-run with APPLY=1 to write.');
  } finally {
    await prisma.onModuleDestroy();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
