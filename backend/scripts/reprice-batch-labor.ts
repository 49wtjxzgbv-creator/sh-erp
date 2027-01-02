/**
 * Re-closes an already-confirmed piecework execution at the assembly's
 * CURRENT labour rate, IN PLACE (2027-01-02 — "перезакрий без
 * компенсуючих сторонніх записів і без історії").
 *
 * The app's own correction flow voids the execution and writes
 * compensating payroll rows, which is right when work is genuinely being
 * re-done. It is not what was wanted here: the rate was corrected the
 * same day, minutes after the confirmation, and a payroll report reading
 * +225 / −225 / +112.50 describes an event that never happened. So this
 * edits the existing rows to the figures they should have carried, and
 * the payroll report shows one clean line per person.
 *
 * What it still does: records ONE audit event. Nothing in any payroll or
 * production report shows it, but a pay figure that changed after
 * confirmation with no record anywhere is the kind of thing that cannot
 * be answered later — by anyone, including the person who asked for it.
 *
 * DRY RUN BY DEFAULT. `--apply` is the only thing that writes.
 *
 *   ops/reprice-batch-labor.sh --order=<uuid>            # показує, нічого не пише
 *   ops/reprice-batch-labor.sh --order=<uuid> --apply
 */
import { PrismaService } from '../src/prisma/prisma.service';

function arg(name: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : undefined;
}

async function main(): Promise<void> {
  const orderId = arg('order');
  const apply = process.argv.includes('--apply');
  const companyId = process.env.SOURCING_BOT_COMPANY_ID ?? process.env.TARGET_COMPANY_ID;
  if (!orderId) throw new Error('--order=<production order uuid> is required.');
  if (!companyId) throw new Error('Neither SOURCING_BOT_COMPANY_ID nor TARGET_COMPANY_ID is set.');

  const prisma = new PrismaService();
  await prisma.onModuleInit();

  /*
   * One interactive transaction for the whole thing: RLS reads
   * `app.current_company_id`, which `set_config` sets PER CONNECTION, so
   * a write outside this block would be rejected by the policy. (Learned
   * the hard way on the stock-group backfill.)
   */
  await prisma.runInTenantTransaction({ companyId, userId: 'reprice-batch-labor' }, async (tx: any) => {
    const order = await tx.productionOrder.findUnique({ where: { id: orderId } });
    if (!order) throw new Error(`Production order ${orderId} not found.`);

    const assembly = await tx.assembly.findUnique({ where: { id: order.assemblyId } });
    if (!assembly) throw new Error('Assembly not found.');

    const units = Number(order.unitsPlanned);
    const rate = Number(assembly.laborCostPerUnit);
    const fundBefore = Number(order.laborCostEur ?? 0);
    const fundAfter = rate * units;
    const delta = fundAfter - fundBefore;

    console.log(`Партія       : ${orderId}`);
    console.log(`Виріб        : ${assembly.article} — ${assembly.name}`);
    console.log(`Одиниць      : ${units}`);
    console.log(`Ставка зараз : ${rate} €/од.`);
    console.log(`Фонд         : ${fundBefore} € → ${fundAfter} € (${delta >= 0 ? '+' : ''}${delta})`);

    if (delta === 0) {
      console.log('\nФонд уже відповідає поточній ставці — нічого робити.');
      return;
    }

    const executions = await tx.productionExecution.findMany({
      where: { productionOrderId: orderId, status: 'CONFIRMED' },
      include: { allocations: true },
    });

    console.log(`\nПідтверджених виконань: ${executions.length}`);
    const plan: Array<{ label: string; from: number; to: number; run: () => Promise<unknown> }> = [];

    for (const execution of executions) {
      /*
       * The same formula the service uses for a PRODUCT execution —
       * (qtyCompleted / unitsPlanned) x fund — so a partial confirmation
       * is re-priced by its own share and not by the whole batch.
       */
      const share = Number(execution.qtyCompleted) / units;
      const amountBefore = Number(execution.totalAmount);
      const amountAfter = Math.round(fundAfter * share * 100) / 100;
      plan.push({
        label: `виконання ${execution.id} (${execution.qtyCompleted} од.)`,
        from: amountBefore,
        to: amountAfter,
        run: () => tx.productionExecution.update({ where: { id: execution.id }, data: { totalAmount: amountAfter } }),
      });

      for (const allocation of execution.allocations) {
        const employee = await tx.employee.findUnique({ where: { id: allocation.employeeId } });
        /*
         * Re-derived from the allocation's own SHARE of the old amount,
         * not from `percent`: an HOURS-mode split has no percent to
         * divide by, and the share it actually received is what both
         * modes agree on.
         */
        const allocShare = amountBefore === 0 ? 0 : Number(allocation.amount) / amountBefore;
        const allocAfter = Math.round(amountAfter * allocShare * 100) / 100;
        plan.push({
          label: `  ${employee?.fullName ?? allocation.employeeId}`,
          from: Number(allocation.amount),
          to: allocAfter,
          run: () => tx.productionExecutionAllocation.update({ where: { id: allocation.id }, data: { amount: allocAfter } }),
        });

        const entries = await tx.payrollEntry.findMany({ where: { sourceAllocationId: allocation.id } });
        for (const entry of entries) {
          plan.push({
            label: `    нарахування ${entry.entryDate.toISOString().slice(0, 10)}`,
            from: Number(entry.amount),
            to: allocAfter,
            run: () => tx.payrollEntry.update({ where: { id: entry.id }, data: { amount: allocAfter } }),
          });
        }
      }
    }

    // The batch's own frozen figures. Totals move by the labour delta
    // only — the materials inside them are real frozen history.
    plan.push({
      label: 'фонд партії',
      from: fundBefore,
      to: fundAfter,
      run: () =>
        tx.productionOrder.update({
          where: { id: orderId },
          data: {
            laborCostEur: fundAfter,
            ...(order.totalLocalCostEur === null ? {} : { totalLocalCostEur: Number(order.totalLocalCostEur) + delta }),
            ...(order.totalGermanCostEur === null ? {} : { totalGermanCostEur: Number(order.totalGermanCostEur) + delta }),
            ...(order.fullCostEur === null ? {} : { fullCostEur: Number(order.fullCostEur) + delta }),
          },
        }),
    });

    // Units still on the shelf carry the new cost; anything shipped or
    // allocated keeps what it was sold at.
    const perUnitDelta = delta / units;
    const goods = await tx.finishedGood.findMany({
      where: { productionOrderId: orderId, status: 'IN_STOCK', customerOrderId: null },
    });
    for (const good of goods) {
      plan.push({
        label: `  одиниця ${good.serialNumber}`,
        from: Number(good.unitCostLocalEur ?? 0),
        to: Number(good.unitCostLocalEur ?? 0) + perUnitDelta,
        run: () =>
          tx.finishedGood.update({
            where: { id: good.id },
            data: {
              ...(good.unitCostLocalEur === null ? {} : { unitCostLocalEur: Number(good.unitCostLocalEur) + perUnitDelta }),
              ...(good.unitCostGermanEur === null ? {} : { unitCostGermanEur: Number(good.unitCostGermanEur) + perUnitDelta }),
            },
          }),
      });
    }

    console.log('\nЗміни:');
    for (const step of plan) {
      console.log(`  ${step.label}: ${step.from} → ${step.to}`);
    }

    if (!apply) {
      console.log('\n=== DRY RUN — нічого не записано. Додайте --apply, щоб застосувати. ===');
      return;
    }

    for (const step of plan) await step.run();

    await tx.auditEvent.create({
      data: {
        companyId,
        actorUserId: null,
        action: 'production_order.labor_repriced_in_place',
        entityType: 'ProductionOrder',
        entityId: orderId,
        before: { laborCostEur: fundBefore },
        after: { laborCostEur: fundAfter, ratePerUnit: rate, executions: executions.map((e: any) => e.id) },
        metadata: { script: 'reprice-batch-labor', reason: 'Labour estimate corrected after confirmation' },
      },
    });

    console.log(`\n=== Застосовано: ${plan.length} зміни. ===`);
  });

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
