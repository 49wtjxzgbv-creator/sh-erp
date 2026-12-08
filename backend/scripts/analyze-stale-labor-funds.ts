/**
 * READ-ONLY analysis (2026-09-20 user request — "перерахуй всі зарплати
 * зважаючи на оновлені ціни специфікацій"): finds every STARTED
 * ProductionOrder (IN_PROGRESS/COMPLETED — laborCostEur only ever gets
 * frozen at start(), see ProductionOrdersService#start's "Cost freezing")
 * across EVERY company whose frozen labor fund no longer matches what it
 * would be at TODAY's Assembly.laborCostPerUnit rate, and reports the
 * blast radius before anything gets touched: how many CONFIRMED
 * ProductionExecutions exist against that fund, and how many of those fall
 * inside a CLOSED PayrollPeriod (Locked spec #13 — a closed period blocks
 * ANY payroll-affecting write for its dates; those executions/PayrollEntry
 * rows must NEVER be touched by whatever recalculation happens next).
 *
 * Deliberately does not write anything. Loops one company at a time using
 * the same `SET LOCAL app.current_company_id` RLS-activation pattern
 * refresh-requirement-snapshots.ts already established, rather than
 * introducing a new BYPASSRLS connection just to read.
 */
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';

function isDateClosed(date: Date, closedPeriods: { periodStart: Date; periodEnd: Date }[]): boolean {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  return closedPeriods.some((p) => p.periodStart <= d && p.periodEnd >= d);
}

async function main() {
  const prisma = new PrismaClient();
  try {
    const companies = await prisma.company.findMany({ select: { id: true, name: true } });
    console.log(`Found ${companies.length} companies.\n`);

    let grandOrders = 0;
    let grandDelta = 0;
    let grandOpenExecs = 0;
    let grandClosedExecs = 0;

    for (const company of companies) {
      await prisma.$transaction(
        async (tx) => {
          await tx.$executeRawUnsafe(`SET LOCAL app.current_company_id = '${company.id}'`);

          const orders = await tx.productionOrder.findMany({
            where: { status: { in: ['IN_PROGRESS', 'COMPLETED'] }, laborCostEur: { not: null } },
            select: { id: true, assemblyId: true, unitsPlanned: true, laborCostEur: true },
          });
          if (orders.length === 0) return;

          const assemblyIds = Array.from(new Set(orders.map((o) => o.assemblyId)));
          const assemblies = await tx.assembly.findMany({
            where: { id: { in: assemblyIds } },
            select: { id: true, name: true, article: true, laborCostPerUnit: true },
          });
          const assemblyById = new Map(assemblies.map((a) => [a.id, a]));

          const closedPeriods = await tx.payrollPeriod.findMany({
            where: { status: 'CLOSED' },
            select: { periodStart: true, periodEnd: true },
          });

          let companyOrders = 0;
          let companyDelta = 0;
          let companyOpenExecs = 0;
          let companyClosedExecs = 0;
          const lines: string[] = [];

          for (const order of orders) {
            const assembly = assemblyById.get(order.assemblyId);
            if (!assembly) continue;
            const currentRate = Number(assembly.laborCostPerUnit);
            const newLaborCostEur = currentRate * Number(order.unitsPlanned);
            const oldLaborCostEur = Number(order.laborCostEur);
            const delta = newLaborCostEur - oldLaborCostEur;
            if (Math.abs(delta) < 0.005) continue;

            const executions = await tx.productionExecution.findMany({
              where: { productionOrderId: order.id, status: 'CONFIRMED' },
              select: { id: true, performedAt: true, totalAmount: true },
            });
            let openExecs = 0;
            let closedExecs = 0;
            for (const ex of executions) {
              if (isDateClosed(ex.performedAt, closedPeriods)) closedExecs++;
              else openExecs++;
            }

            companyOrders++;
            companyDelta += delta;
            companyOpenExecs += openExecs;
            companyClosedExecs += closedExecs;

            lines.push(
              `  ${assembly.article ?? ''} ${assembly.name} — order ${order.id}: ` +
                `laborCostEur ${oldLaborCostEur.toFixed(2)} -> ${newLaborCostEur.toFixed(2)} (Δ ${delta >= 0 ? '+' : ''}${delta.toFixed(2)}), ` +
                `confirmed executions: ${executions.length} (${openExecs} eligible, ${closedExecs} LOCKED in a closed payroll period)`,
            );
          }

          if (companyOrders > 0) {
            console.log(`=== ${company.name} (${company.id}) ===`);
            lines.forEach((l) => console.log(l));
            console.log(
              `  Subtotal: ${companyOrders} orders, Δ ${companyDelta >= 0 ? '+' : ''}${companyDelta.toFixed(2)} EUR, ` +
                `${companyOpenExecs} confirmed executions eligible for recalculation, ${companyClosedExecs} locked (would stay untouched)\n`,
            );
          }

          grandOrders += companyOrders;
          grandDelta += companyDelta;
          grandOpenExecs += companyOpenExecs;
          grandClosedExecs += companyClosedExecs;
        },
        { timeout: 60000 },
      );
    }

    console.log('=== GRAND TOTAL (all companies) ===');
    console.log(`Orders with a stale labor fund: ${grandOrders}`);
    console.log(`Total fund delta: ${grandDelta >= 0 ? '+' : ''}${grandDelta.toFixed(2)} EUR`);
    console.log(`Confirmed executions eligible for recalculation: ${grandOpenExecs}`);
    console.log(`Confirmed executions LOCKED in a closed payroll period (untouched either way): ${grandClosedExecs}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
