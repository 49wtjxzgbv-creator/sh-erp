import { useTranslations } from 'next-intl';
import { LABEL_SIZES, DEFAULT_LABEL_SIZE, type LabelSizeId, type SelectedLabel } from './product-labels';

/**
 * The actual printable markup, extracted out of ProductLabelsDialog so the
 * new-tab preview (catalog/page.tsx's `?print=1&labels=...` branch) can
 * render the exact same labels without re-opening the dialog — that state
 * (which products, how many copies, which size) lives in the URL for the
 * preview instead of the dialog's local React state.
 *
 * Deliberately has NO PrintDocumentHeader: a title and a timestamp at the
 * top push every label down and across, which on a sheet of stickers is
 * the difference between cutting on the line and cutting through the
 * article number. Each label identifies itself.
 */
export function ProductLabelsPrintContent({
  labelInstances,
  size = DEFAULT_LABEL_SIZE,
}: {
  labelInstances: SelectedLabel[];
  size?: LabelSizeId;
}) {
  const t = useTranslations('catalog');
  const { width, height } = LABEL_SIZES[size];
  // Below this the name and the cell have nowhere to go — the article is
  // the one thing a label must always carry.
  const compact = height < 30;

  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: `repeat(auto-fill, ${width}mm)`,
        justifyContent: 'start',
      }}
    >
      {labelInstances.map((label, i) => (
        <div
          key={i}
          style={{
            width: `${width}mm`,
            height: `${height}mm`,
            /*
             * Explicit, not inherited: measured in a browser (2026-12-13)
             * a 70×37 label came out 76.5×43.5 because the padding and the
             * border add onto a content-box. A label's size is its OUTSIDE
             * size — that is what gets cut and stuck on a bin — so this
             * must not depend on whatever global reset happens to be in
             * scope when the sheet renders.
             */
            boxSizing: 'border-box',
            // Dashed on the inside edge so neighbouring labels share one
            // cut line instead of printing two 0.5mm apart.
            border: '1px dashed #999',
            marginRight: '-1px',
            marginBottom: '-1px',
            padding: compact ? '1.5mm 2mm' : '3mm',
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
            gap: compact ? '0.5mm' : '1mm',
            // A label cut in half by a page break is waste paper.
            breakInside: 'avoid',
            pageBreakInside: 'avoid',
          }}
        >
          {label.code && !compact && <div style={{ fontSize: '2.5mm', lineHeight: 1.1 }}>{label.code}</div>}
          <div style={{ fontSize: compact ? '3.5mm' : '5mm', fontWeight: 700, lineHeight: 1.1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {label.article}
          </div>
          <div
            style={{
              fontSize: compact ? '2.2mm' : '3mm',
              lineHeight: 1.15,
              overflow: 'hidden',
              // Two lines of name, then cut — a long name must never push
              // the cell out of the label.
              display: '-webkit-box',
              WebkitLineClamp: compact ? 1 : 2,
              WebkitBoxOrient: 'vertical',
            }}
          >
            {label.name}
          </div>
          {label.cell && (
            <div style={{ fontSize: compact ? '2.2mm' : '3mm', lineHeight: 1.1, whiteSpace: 'nowrap', overflow: 'hidden' }}>
              {t('cell')}: {label.cell}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
