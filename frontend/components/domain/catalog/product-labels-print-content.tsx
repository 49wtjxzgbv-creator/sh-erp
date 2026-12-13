import { useTranslations } from 'next-intl';
import {
  LABEL_LAYOUTS,
  DEFAULT_LABEL_SIZE,
  labelDimensions,
  articleFontMm,
  labelSquareMm,
  productLabelQrPayload,
  type LabelSizeId,
  type SelectedLabel,
} from './product-labels';
import { QrCode } from './qr-code';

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
 *
 * Фото замість назви (2026-12-13 — "на самій етикетці теж [фото], а назву
 * з етикетки забери"): on a bin label the photo is what the eye actually
 * matches against the part in hand, while the name was eating two of the
 * four lines a sticker has. What is left is read at three distances —
 * photo from across the aisle, article from arm's length, QR from a
 * phone held against it.
 *
 * Layout: the article across the FULL width on top, photo · cell · QR in
 * a row beneath. Measured on a rendered sheet (2026-12-13), the obvious
 * photo|article|QR row left the article a 20mm column on a 63mm label
 * and clipped 16 of 18 articles — giving it the whole width instead is
 * what makes "bigger and bolder" possible at all.
 *
 * `photoUrls` is passed in rather than carried on the label itself
 * because a presigned URL expires — the dialog and the preview each
 * resolve a fresh one for the same productId at the moment they print.
 */
export function ProductLabelsPrintContent({
  labelInstances,
  size = DEFAULT_LABEL_SIZE,
  photoUrls,
  withPhoto = true,
  withQr = true,
  origin,
}: {
  labelInstances: SelectedLabel[];
  size?: LabelSizeId;
  photoUrls?: Record<string, string | undefined>;
  withPhoto?: boolean;
  withQr?: boolean;
  /** Absolute origin the QR points at — only known in the browser, so the caller fills it in once mounted. */
  origin?: string;
}) {
  const t = useTranslations('catalog');
  const { columns } = LABEL_LAYOUTS[size];
  const { width, height } = labelDimensions(size);
  // Below this the label holds the article, the photo and the QR, and
  // nothing else fits beside them.
  const compact = height < 30;
  const padding = compact ? 1.5 : 2.5;
  const gap = compact ? 1 : 1.5;
  const contentWidth = width - 2 * padding;
  const contentHeight = height - 2 * padding;

  return (
    <div
      style={{
        display: 'grid',
        // Explicit column count, not auto-fill: the grid is chosen to
        // divide the page, so it must tile exactly even if a rounding
        // error makes the row a hair wider than the sheet.
        gridTemplateColumns: `repeat(${columns}, ${width}mm)`,
        justifyContent: 'start',
      }}
    >
      {/*
        * The photo/QR row claims its height first and the article takes
        * what is left — the other way round, a three-line article left a
        * 5mm QR nothing could scan (seen on a rendered sheet).
        */}
      {labelInstances.map((label, i) => {
        const photoUrl = withPhoto ? photoUrls?.[label.productId] : undefined;
        const squareSide = withPhoto || withQr ? labelSquareMm(width, contentHeight) : 0;
        const article = articleFontMm({
          availableHeightMm: contentHeight - (squareSide ? squareSide + gap : 0),
          textWidthMm: contentWidth,
          articleLength: label.article.length,
        });

        return (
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
              padding: `${padding}mm`,
              overflow: 'hidden',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'center',
              gap: `${gap}mm`,
              // A label cut in half by a page break is waste paper.
              breakInside: 'avoid',
              pageBreakInside: 'avoid',
            }}
          >
            {/*
             * Sized to the line count it was fitted for — picking a font
             * for two lines and then allowing three is how text pushes
             * the photo out of the label.
             */}
            <div
              style={{
                fontSize: `${article.fontMm}mm`,
                fontWeight: 800,
                letterSpacing: '-0.02em',
                lineHeight: 1.05,
                overflow: 'hidden',
                /*
                 * `break-all`, not `anywhere`: with hyphens in the
                 * article the browser prefers to break at them, so
                 * `ДУЖЕ-ДОВГИЙ-АРТИКУЛ-12` wrapped as `ДУЖЕ-` + the
                 * rest and clipped — the first line held five of the
                 * eleven characters it was sized for. Breaking anywhere
                 * fills every line, which is what the fit assumes.
                 */
                wordBreak: 'break-all',
                display: '-webkit-box',
                WebkitLineClamp: article.lines,
                WebkitBoxOrient: 'vertical',
              }}
            >
              {label.article}
            </div>

            <div style={{ display: 'flex', flexDirection: 'row', alignItems: 'center', gap: `${gap}mm`, minHeight: 0 }}>
              {photoUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={photoUrl}
                  alt=""
                  style={{
                    width: `${squareSide}mm`,
                    height: `${squareSide}mm`,
                    flex: `0 0 ${squareSide}mm`,
                    // `contain`, not `cover`: a part cropped square stops
                    // being recognisable, which is the whole point of
                    // putting it on the label.
                    objectFit: 'contain',
                  }}
                />
              )}
              <div style={{ flex: '1 1 auto', minWidth: 0, overflow: 'hidden' }}>
                {label.cell && (
                  <div style={{ fontSize: compact ? '2.4mm' : '3.2mm', fontWeight: 600, lineHeight: 1.15, overflowWrap: 'anywhere' }}>
                    {t('cell')}: {label.cell}
                  </div>
                )}
                {label.code && !compact && (
                  <div style={{ fontSize: '2.5mm', lineHeight: 1.15, overflowWrap: 'anywhere' }}>{label.code}</div>
                )}
              </div>
              {withQr && origin && <QrCode value={productLabelQrPayload(origin, label.productId)} sizeMm={squareSide} />}
            </div>
          </div>
        );
      })}
    </div>
  );
}
