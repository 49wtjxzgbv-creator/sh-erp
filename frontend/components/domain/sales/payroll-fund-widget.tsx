'use client';

import { useTranslations } from 'next-intl';
import { usePayrollFundSummary } from '@/lib/hooks/use-sales';
import { useFilesForEntities } from '@/lib/hooks/use-files';
import { formatEur } from '@/lib/utils';
import { Avatar } from '@/components/ui/avatar';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table';
import { CollapsibleCard } from '@/components/domain/sales/collapsible-card';
import { useIsPrintPreview } from '@/components/domain/print/print-area';

/**
 * "Фонд заробітної плати на все замовлення" — REAL PayrollEntry ledger
 * (`earnedActual`), i.e. what's actually been earned/paid on this order,
 * plus the live BOM-rate "Оцінено по специфікаціях" breakdown.
 *
 * 2026-09-16 user request ("забери оцінено за поточними ставками закладено
 * фактично і блок виготовлено працівниками"): the frozen batch-start
 * estimate (`actual`) and the per-article "Виготовлено працівниками"
 * aggregate (`byArticle`) stay dropped — `getPayrollFundSummary` still
 * computes and returns them (used elsewhere, e.g.
 * CustomerOrdersService#getProfitReport reads `earnedActual` from the same
 * call), this widget just doesn't display them. The per-employee/per-article
 * breakdown that used to live in that dropped "Виготовлено працівниками"
 * table is still available, grouped by employee instead, in
 * `OrderPayrollByEmployee` (a sibling component, not part of this card).
 *
 * 2026-09-17 follow-up ("зник пункт оцінена заробітна плата... по
 * специфікаціях виробів, поверни"): the live estimate
 * (`estimated`/`estimatedByArticle`) is back — same "Оцінка по виробах (за
 * поточними ставками)" table as before, photo+article+qty+amount, always
 * expanded (no click needed). Deliberately has NO print button of its own
 * this time ("на друк не додавай цей пункт") — `OrderPayrollPrint` below
 * never included this breakdown to begin with, so leaving it out of print
 * needs no extra code, just not adding any.
 *
 * Extracted from sales/[id]/page.tsx (2026-08-30) so План виробництва's
 * order detail page can show it too — `defaultOpen` lets that standalone-
 * tab caller start expanded (the Sales page still starts collapsed).
 *
 * `OrderPayrollPrint` USED to live here and moved to
 * `OrderPayrollByEmployee` (2027-01-02 — "там є кнопка друку по кожному
 * окремо а загально по замовленню друку немає"). It was never missing:
 * this card starts COLLAPSED on the Sales order page, so the one button
 * that prints the whole order sat behind a click, under a card showing
 * two summary figures, while the per-employee buttons it belongs next to
 * were in plain sight one card below. All three callers of this widget
 * render that one too, so nothing lost the button by the move.
 *
 * `useIsPrintPreview()` forces this card open on preview mode (2026-09-16
 * real bug found live — "коли натискаю переглянути... білий екран"). Kept
 * after the print moved out: this card is collapsed by default, and a
 * preview page that renders it shut shows an empty box where the payroll
 * section is expected.
 */
export function PayrollFundWidget({ orderId, defaultOpen, orderLabel }: { orderId: string; defaultOpen?: boolean; orderLabel?: string }) {
  const t = useTranslations('sales');
  const { data: fund } = usePayrollFundSummary(orderId);
  const isPreview = useIsPrintPreview();
  const assemblyIds = fund?.estimatedByArticle.map((l) => l.assemblyId) ?? [];
  const { data: photosByAssembly } = useFilesForEntities('Assembly', assemblyIds, 'ASSEMBLY_PHOTO');
  if (!fund) return null;

  return (
    <CollapsibleCard title={t('payrollFund')} contentClassName="space-y-3" defaultOpen={defaultOpen || isPreview}>
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        <div>
          <p className="text-xs text-muted-foreground">{t('payrollFundEstimated')}</p>
          <p className="text-sm font-medium">{formatEur(fund.estimated)}</p>
          <p className="text-[11px] text-muted-foreground">{t('payrollFundEstimatedHint')}</p>
        </div>
        <div>
          <p className="text-xs text-muted-foreground">{t('payrollFundEarned')}</p>
          <p className="text-sm font-medium">{formatEur(fund.earnedActual)}</p>
        </div>
      </div>

      {fund.estimatedByArticle.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-muted-foreground">{t('payrollFundEstimatedByArticle')}</p>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('payrollFundArticle')}</TableHead>
                <TableHead>{t('payrollFundQtyNeeded')}</TableHead>
                <TableHead>{t('payrollFundEstimated')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {fund.estimatedByArticle.map((line) => (
                <TableRow key={line.assemblyId}>
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <Avatar src={photosByAssembly?.[line.assemblyId]?.[0]?.downloadUrl} size="sm" />
                      <div className="min-w-0">
                        {line.article && <p className="truncate text-xs text-muted-foreground">{line.article}</p>}
                        <p className="max-w-[240px] truncate text-sm" title={line.assemblyName}>
                          {line.assemblyName}
                        </p>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>{line.qtyNeeded}</TableCell>
                  <TableCell>{formatEur(line.estimatedAmount)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </CollapsibleCard>
  );
}
