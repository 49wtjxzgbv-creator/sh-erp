'use client';

import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { useFilesForEntities } from '@/lib/hooks/use-files';
import { PrintArea, PrintDocumentHeader, PreviewButton } from '@/components/domain/print/print-area';
import { usePrintOptions, PrintOptionsDialog, type PrintColumnOption, type PrintRowOption } from '@/components/domain/print/print-options';
import { Avatar } from '@/components/ui/avatar';
import type { MaterialIssueRequestDetail } from '@/lib/api-client/material-issue-requests';

/**
 * Аркуш збирання за заявкою (2026-12-13 — "коли комірнику приходить
 * заявка в цех він може її роздрукувати щоб піти по ній збирати").
 *
 * The page already had a «Друкувати» button, and it printed a blank
 * sheet: the app's print CSS hides `body *` and reveals only an active
 * `.print-area` (globals.css), and this page never had one. So this is
 * the print view that button always implied.
 *
 * Built for the walk, not for the file: what is still owed (required
 * minus already issued, NOT the original figure), where to find it (photo
 * + article), how much the shelf claims to hold, and an empty box to
 * write what was actually taken — the number that gets typed back in
 * afterwards.
 *
 * What is owed is NOT a ceiling (2026-12-13 — "комірник може видати ж і
 * більше не тільки менше", and the backend's issue() says the same in
 * its own comment: no cap at requiredQty, a fitter needing three more
 * bolts should not need a new document). So a line that is already
 * fully issued stays on the sheet, carrying what went out so far
 * underneath its name — it is a fact, not a closed door. Unticking
 * «позиції, що вже видані» drops them for a walk where they are only
 * noise.
 */
export const ISSUE_REQUEST_PRINT_AREA_ID = 'material-issue-request';

export function IssueRequestPrint({ request }: { request: MaterialIssueRequestDetail }) {
  const t = useTranslations('inventory');
  const tp = useTranslations('print');

  const productIds = useMemo(() => request.lines.map((line) => line.productId), [request.lines]);
  const { data: photosByProduct } = useFilesForEntities('Product', productIds, 'PRODUCT_PHOTO');

  const columns: PrintColumnOption[] = [
    { id: 'article', label: t('issueRequestArticle') },
    { id: 'name', label: t('issueRequestName') },
    { id: 'required', label: t('issueRequestPrintOutstanding') },
    { id: 'stock', label: t('issueRequestInStock') },
    { id: 'picked', label: t('issueRequestPrintPickedBlank') },
    { id: 'note', label: t('issueRequestPrintNote') },
    /*
     * Not a column — a filter, same trick pick-list-print.tsx uses for
     * «повний склад». Phrased as INCLUDE rather than "only outstanding"
     * because every option in this dialog starts ticked: ticked prints
     * the document in full, unticking narrows it to what is still owed.
     */
    { id: 'closedLines', label: t('issueRequestPrintClosedLines') },
  ];

  /* Every line is pickable individually — half a заявка is a normal walk. */
  const rows: PrintRowOption[] = request.lines.map((line) => ({
    id: line.id,
    label: `${line.article} — ${line.name}`,
    photoUrl: photosByProduct?.[line.productId]?.[0]?.downloadUrl,
  }));

  const printOptions = usePrintOptions({ columns, hasPhotos: true, id: ISSUE_REQUEST_PRINT_AREA_ID });

  const lines = request.lines.filter(
    (line) =>
      printOptions.isRowVisible(line.id) &&
      (printOptions.isColumnVisible('closedLines') || line.requiredQty - line.issuedQty > 0),
  );
  const subtitle = [
    request.customerOrder?.orderNumber ?? t('issueRequestNoOrder'),
    request.customerOrder?.clientName,
    request.customerOrder?.deadline ? new Date(request.customerOrder.deadline).toLocaleDateString() : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <>
      <div className="flex flex-wrap gap-2 print:hidden">
        <PrintOptionsDialog
          open={printOptions.open}
          onOpenChange={printOptions.setOpen}
          columns={columns}
          hasPhotos
          rows={rows}
          onConfirm={printOptions.confirm}
          triggerLabel={t('issueRequestPrint')}
        />
        <PreviewButton printAreaId={ISSUE_REQUEST_PRINT_AREA_ID} />
      </div>

      {/*
        * `portal`: these buttons live in the page header, and that header
        * is `print:hidden` — without it the whole sheet was inside a
        * `display: none` ancestor and printing produced a blank page.
        */}
      <PrintArea portal printAreaId={printOptions.printAreaId}>
        <PrintDocumentHeader title={`${t('issueRequestPrintTitle')} ${request.number}`} subtitle={subtitle} />
        {request.comment && <p className="mb-2 text-sm">{request.comment}</p>}
        <table>
          <thead>
            <tr>
              <th className="w-8">№</th>
              {printOptions.includePhotos && <th className="print-photo-col">{tp('photoColumn')}</th>}
              {printOptions.isColumnVisible('article') && <th>{t('issueRequestArticle')}</th>}
              {printOptions.isColumnVisible('name') && <th>{t('issueRequestName')}</th>}
              {printOptions.isColumnVisible('required') && <th>{t('issueRequestPrintOutstanding')}</th>}
              {printOptions.isColumnVisible('stock') && <th>{t('issueRequestInStock')}</th>}
              {printOptions.isColumnVisible('picked') && <th className="w-24">{t('issueRequestPrintPickedBlank')}</th>}
              {printOptions.isColumnVisible('note') && <th>{t('issueRequestPrintNote')}</th>}
            </tr>
          </thead>
          <tbody>
            {lines.map((line, index) => {
              const outstanding = line.requiredQty - line.issuedQty;
              return (
                <tr key={line.id}>
                  <td className="text-right tabular-nums">{index + 1}</td>
                  {printOptions.includePhotos && (
                    <td>
                      <Avatar src={photosByProduct?.[line.productId]?.[0]?.downloadUrl} size="lg" />
                    </td>
                  )}
                  {printOptions.isColumnVisible('article') && <td className="tabular-nums">{line.article}</td>}
                  {printOptions.isColumnVisible('name') && (
                    <td>
                      {line.name}
                      {/* Said on the line itself rather than in a column of
                          its own: for most rows it is zero, and an A4 pick
                          sheet has no width to spare. */}
                      {line.issuedQty > 0 && (
                        <span className="block text-xs">
                          {t('issueRequestPrintAlreadyIssued', { qty: line.issuedQty })}
                        </span>
                      )}
                    </td>
                  )}
                  {printOptions.isColumnVisible('required') && (
                    <td className="text-right tabular-nums">
                      {outstanding > 0 ? outstanding : 0}
                      {line.unit ? ` ${line.unit}` : ''}
                    </td>
                  )}
                  {printOptions.isColumnVisible('stock') && (
                    <td className="text-right tabular-nums">
                      {line.stockQty}
                      {line.unit ? ` ${line.unit}` : ''}
                    </td>
                  )}
                  {/* Deliberately empty — this is the column the storekeeper writes in. */}
                  {printOptions.isColumnVisible('picked') && <td>&nbsp;</td>}
                  {printOptions.isColumnVisible('note') && <td>{line.note ?? ''}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="mt-8 text-xs">
          {tp('issuedBy')}: ____________________&nbsp;&nbsp;&nbsp;&nbsp;{tp('receivedBy')}: ____________________
        </p>
      </PrintArea>
    </>
  );
}
