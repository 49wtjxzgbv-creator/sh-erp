'use client';

import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Download, Loader2, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { EmptyState } from '@/components/ui/empty-state';
import { LoadingBlock } from '@/components/ui/loading-block';
import { toast } from '@/lib/hooks/use-toast';
import { useCustomerOrders } from '@/lib/hooks/use-sales';
import {
  useCreateInvoiceReport,
  useDeleteInvoiceReport,
  useInvoiceReport,
  useInvoiceReports,
  useRefreshInvoiceReport,
  useUpdateInvoiceReport,
} from '@/lib/hooks/use-reports';
import { getInvoiceReportPdf, type InvoiceReportLine } from '@/lib/api-client/reports';

/**
 * Invoice reports (2026-12-19 — "обирати замовлення для яких він
 * потрібен і мати можливість редагувати цей звіт").
 *
 * The editing is not a nicety bolted onto a generated document; it is
 * the point. Three things on a real sheet cannot be read off the
 * attachments by any amount of code: an invoice covering two orders and
 * split at a line item, an invoice that exists only as a photograph,
 * and an invoice with no attachment at all. Each has a control here, and
 * «Оновити з документів» re-reads the files without touching any of them.
 */
export default function InvoiceSummaryPage() {
  const t = useTranslations('reports');

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const { data: reports, isLoading } = useInvoiceReports();
  const { data: report } = useInvoiceReport(selectedId);

  if (isLoading) return <LoadingBlock />;

  return (
    <div className="grid gap-4 lg:grid-cols-[320px_1fr]">
      <Card className="space-y-2 p-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold">{t('invoiceReports')}</h2>
          <Button size="sm" variant="outline" onClick={() => setCreating(true)}>
            <Plus className="mr-1 h-4 w-4" />
            {t('newReport')}
          </Button>
        </div>

        {(reports ?? []).length === 0 && !creating ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{t('noReportsYet')}</p>
        ) : null}

        <ul className="space-y-1">
          {(reports ?? []).map((r) => (
            <li key={r.id}>
              <button
                type="button"
                onClick={() => {
                  setSelectedId(r.id);
                  setCreating(false);
                }}
                className={`w-full rounded-md px-2 py-2 text-left text-sm hover:bg-muted ${selectedId === r.id ? 'bg-muted' : ''}`}
              >
                <div className="font-medium">{r.name}</div>
                <div className="text-xs text-muted-foreground">
                  {r.orderNumbers.join(', ') || '—'}
                </div>
                <div className="text-xs tabular-nums text-muted-foreground">
                  {t('invoicesCount', { count: r.invoiceCount })} · {formatEur(r.total)}
                </div>
              </button>
            </li>
          ))}
        </ul>
      </Card>

      {creating ? (
        <NewReportCard
          onCreated={(id) => {
            setSelectedId(id);
            setCreating(false);
          }}
          onCancel={() => setCreating(false)}
        />
      ) : report ? (
        <ReportEditor key={report.id} reportId={report.id} />
      ) : (
        <EmptyState title={t('pickOrCreateReport')} />
      )}
    </div>
  );
}

/** Choosing the orders. Their sequence here is the sequence they print in — "441639 поміняй це з цим 440172 місцями" (2026-12-17). */
function NewReportCard({ onCreated, onCancel }: { onCreated: (id: string) => void; onCancel: () => void }) {
  const t = useTranslations('reports');
  const [name, setName] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const { data: orders } = useCustomerOrders({ limit: 200 });
  const create = useCreateInvoiceReport();

  const toggle = (id: string) =>
    setPicked((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  /*
   * The name writes itself from the orders (2026-12-19 — "не працює
   * кнопка сформувати").
   *
   * It did not work because it was DISABLED, waiting for a name nobody
   * had been asked for: the button simply sat there grey with no
   * explanation, which is a dead end I built. A report over 441639 and
   * 440172 has an obvious name, so it gets one and the field becomes an
   * override rather than a toll gate. The only thing that can now block
   * the button is having picked no orders — and that says so out loud.
   */
  const pickedNumbers = picked
    .map((id) => orders?.items.find((o) => o.id === id)?.orderNumber?.trim() || t('noOrderNumber'))
    .join(', ');
  const effectiveName = name.trim() || (picked.length > 0 ? `${t('invoiceSummary')} · ${pickedNumbers}` : '');

  return (
    <Card className="space-y-4 p-4">
      <div className="space-y-1.5">
        <Label htmlFor="report-name">{t('reportName')}</Label>
        <Input
          id="report-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={effectiveName || t('reportNamePlaceholder')}
        />
      </div>

      <div className="space-y-1.5">
        <Label>{t('pickOrders')}</Label>
        <p className="text-xs text-muted-foreground">{t('pickOrdersHint')}</p>
        <div className="max-h-80 space-y-1 overflow-y-auto rounded-md border p-2">
          {(orders?.items ?? []).map((o) => {
            const at = picked.indexOf(o.id);
            return (
              <label key={o.id} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-sm hover:bg-muted">
                <input type="checkbox" checked={at !== -1} onChange={() => toggle(o.id)} />
                {/* The number shows WHERE in the sequence it will print, which is the thing being chosen. */}
                <span className="w-6 text-xs tabular-nums text-muted-foreground">{at === -1 ? '' : at + 1}</span>
                <span className="font-medium">{o.orderNumber?.trim() || t('noOrderNumber')}</span>
                <span className="text-muted-foreground">{o.clientName}</span>
              </label>
            );
          })}
        </div>
      </div>

      <div className="flex gap-2">
        <Button
          disabled={picked.length === 0 || create.isPending}
          onClick={async () => {
            try {
              const made = await create.mutateAsync({ name: effectiveName, orderIds: picked });
              onCreated(made.id);
            } catch (err) {
              toast.error((err as Error).message, t('reportBuildFailed'));
            }
          }}
        >
          {create.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
          {t('buildReport')}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          {t('cancel')}
        </Button>
      </div>
      {/* A disabled button must always say what it is waiting for. */}
      {picked.length === 0 ? <p className="text-xs text-muted-foreground">{t('pickAtLeastOneOrder')}</p> : null}
      {/* Every attached PDF is opened and read, so this is not instant. */}
      {create.isPending ? <p className="text-xs text-muted-foreground">{t('readingAttachments')}</p> : null}
    </Card>
  );
}

function ReportEditor({ reportId }: { reportId: string }) {
  const t = useTranslations('reports');
  const { data: report } = useInvoiceReport(reportId);
  const update = useUpdateInvoiceReport(reportId);
  const refresh = useRefreshInvoiceReport(reportId);
  const remove = useDeleteInvoiceReport();
  const [downloading, setDownloading] = useState(false);

  const grandTotal = useMemo(
    () =>
      (report?.orders ?? []).reduce(
        (sum, o) => sum + o.lines.filter((l) => !l.excluded).reduce((s, l) => s + (l.amount ?? 0), 0),
        0,
      ),
    [report],
  );

  if (!report) return <LoadingBlock />;

  const save = async (input: Parameters<typeof update.mutateAsync>[0]) => {
    try {
      await update.mutateAsync(input);
    } catch (err) {
      toast.error((err as Error).message, t('saveFailed'));
    }
  };

  return (
    <Card className="space-y-4 p-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-48 flex-1 space-y-1.5">
          <Label htmlFor="name">{t('reportName')}</Label>
          <Input
            id="name"
            defaultValue={report.name}
            onBlur={(e) => e.target.value !== report.name && save({ name: e.target.value })}
          />
        </div>
        <div className="space-y-1.5">
          <Label>{t('pdfLanguage')}</Label>
          <Select value={report.language} onValueChange={(language) => save({ language: language as 'uk' | 'de' })}>
            <SelectTrigger className="w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="uk">{t('languageUk')}</SelectItem>
              <SelectItem value="de">{t('languageDe')}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Button
          variant="outline"
          onClick={async () => {
            const result = await refresh.mutateAsync();
            toast.success(t('refreshedAdded', { count: result.added }), t('refreshed'));
          }}
          disabled={refresh.isPending}
        >
          {refresh.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}
          {t('refreshFromDocuments')}
        </Button>
        <Button
          onClick={async () => {
            setDownloading(true);
            try {
              const blob = await getInvoiceReportPdf(reportId);
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = `${report.name}.pdf`;
              a.click();
              URL.revokeObjectURL(url);
            } finally {
              setDownloading(false);
            }
          }}
          disabled={downloading}
        >
          {downloading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Download className="mr-2 h-4 w-4" />}
          {t('downloadPdf')}
        </Button>
        <Button
          variant="ghost"
          onClick={async () => {
            await remove.mutateAsync(reportId);
          }}
        >
          <Trash2 className="h-4 w-4" />
        </Button>
      </div>

      {report.orders.map((order) => {
        const total = order.lines.filter((l) => !l.excluded).reduce((s, l) => s + (l.amount ?? 0), 0);
        return (
          <div key={order.customerOrderId} className="space-y-1">
            <div className="flex items-baseline gap-2">
              <h3 className="font-semibold">
                {t('order')} {order.orderNumber}
              </h3>
              <span className="text-xs text-muted-foreground">{order.client}</span>
            </div>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-40">{t('invoiceNumber')}</TableHead>
                  <TableHead className="w-36">{t('invoiceDate')}</TableHead>
                  <TableHead className="w-40 text-right">{t('invoiceAmount')}</TableHead>
                  <TableHead>{t('invoiceNote')}</TableHead>
                  <TableHead className="w-24">{t('onTheSheet')}</TableHead>
                  <TableHead className="w-12" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {order.lines.map((line) => (
                  <LineRow key={line.id} line={line} onSave={(patch) => save({ lines: [{ id: line.id, ...patch }] })} />
                ))}
                <AddLineRow
                  onAdd={(input) => save({ newLines: [{ customerOrderId: order.customerOrderId, ...input }] })}
                />
              </TableBody>
            </Table>
            <div className="flex justify-end gap-3 border-t pt-1 text-sm font-semibold tabular-nums">
              <span>{t('orderTotal')}</span>
              <span>{formatEur(total)}</span>
            </div>
          </div>
        );
      })}

      {report.orders.length > 1 ? (
        <div className="flex justify-end gap-3 border-t-2 pt-2 text-base font-semibold tabular-nums">
          {/* Shown here but deliberately NOT on the sheet: one invoice can
              be split across two orders, and a grand total invites adding
              figures that are already apportioned. */}
          <span>{t('allOrdersTotal')}</span>
          <span>{formatEur(grandTotal)}</span>
        </div>
      ) : null}
    </Card>
  );
}

function LineRow({ line, onSave }: { line: InvoiceReportLine; onSave: (patch: Record<string, unknown>) => void }) {
  const t = useTranslations('reports');
  return (
    <TableRow className={line.excluded ? 'opacity-50' : undefined}>
      <TableCell>
        <Input
          defaultValue={line.invoiceNumber}
          onBlur={(e) => e.target.value !== line.invoiceNumber && onSave({ invoiceNumber: e.target.value })}
          className="h-8"
        />
        <div className="mt-0.5 flex gap-1 text-[11px] text-muted-foreground">
          {line.alsoInPln ? <span>{t('polandTag')}</span> : null}
          {line.source === 'MANUAL' ? <span>{t('manualTag')}</span> : null}
          {/* A document nobody could read — the figure has to be typed, and saying so beats a silent zero. */}
          {line.unreadable ? <span className="text-amber-600">{t('unreadableTag')}</span> : null}
        </div>
      </TableCell>
      <TableCell>
        <Input
          type="date"
          defaultValue={line.documentDate ? line.documentDate.slice(0, 10) : ''}
          onBlur={(e) => e.target.value && onSave({ documentDate: new Date(e.target.value).toISOString() })}
          className="h-8"
        />
      </TableCell>
      <TableCell>
        <Input
          type="number"
          step="0.01"
          min="0"
          defaultValue={line.amount ?? ''}
          placeholder={t('enterAmount')}
          onBlur={(e) => e.target.value !== '' && Number(e.target.value) !== line.amount && onSave({ amount: Number(e.target.value) })}
          className="h-8 text-right tabular-nums"
        />
      </TableCell>
      <TableCell>
        <Input
          defaultValue={line.note ?? ''}
          placeholder={t('notePlaceholder')}
          onBlur={(e) => (e.target.value || null) !== line.note && onSave({ note: e.target.value })}
          className="h-8"
        />
      </TableCell>
      <TableCell>
        <input
          type="checkbox"
          checked={!line.excluded}
          onChange={(e) => onSave({ excluded: !e.target.checked })}
          aria-label={t('onTheSheet')}
        />
      </TableCell>
      <TableCell>
        {/*
          Distinct from the checkbox beside it, and the difference
          matters: unticking keeps the line in the report and off the
          sheet, deleting takes it out of the report altogether. A line
          removed here does NOT come back on «Оновити з документів» —
          the removal is remembered.
        */}
        <Button
          size="sm"
          variant="ghost"
          aria-label={t('deleteLine')}
          title={t('deleteLineHint')}
          onClick={() => onSave({ delete: true })}
        >
          <Trash2 className="h-4 w-4" />
        </Button>
      </TableCell>
    </TableRow>
  );
}

/** An invoice with no attachment anywhere — 224727 and its two siblings were exactly this. */
function AddLineRow({ onAdd }: { onAdd: (input: { invoiceNumber: string; amount: number }) => void }) {
  const t = useTranslations('reports');
  const [number, setNumber] = useState('');
  const [amount, setAmount] = useState('');

  return (
    <TableRow>
      <TableCell>
        <Input value={number} onChange={(e) => setNumber(e.target.value)} placeholder={t('addInvoiceNumber')} className="h-8" />
      </TableCell>
      <TableCell />
      <TableCell>
        <Input
          type="number"
          step="0.01"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          placeholder={t('addInvoiceAmount')}
          className="h-8 text-right tabular-nums"
        />
      </TableCell>
      <TableCell colSpan={3}>
        <Button
          size="sm"
          variant="outline"
          disabled={number.trim() === '' || amount === ''}
          onClick={() => {
            onAdd({ invoiceNumber: number.trim(), amount: Number(amount) });
            setNumber('');
            setAmount('');
          }}
        >
          <Plus className="mr-1 h-4 w-4" />
          {t('addLine')}
        </Button>
      </TableCell>
    </TableRow>
  );
}

function formatEur(n: number): string {
  return `${new Intl.NumberFormat('uk-UA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n)} €`;
}
