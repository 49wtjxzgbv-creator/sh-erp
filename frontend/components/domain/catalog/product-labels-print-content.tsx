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
 *
 * Фото замість назви (2026-12-13 — "на самій етикетці теж [фото], а назву
 * з етикетки забери"): on a bin label the photo is what the eye actually
 * matches against the part in hand, while the name was eating two of the
 * four lines a 70×37 sticker has.
 *
 * `photoUrls` is passed in rather than carried on the label itself
 * because a presigned URL expires — the dialog and the preview each
 * resolve a fresh one for the same productId at the moment they print.
 */
export function ProductLabelsPrintContent({
  labelInstances,
  size = DEFAULT_LABEL_SIZE,
  photoUrls,
}: {
  labelInstances: SelectedLabel[];
  size?: LabelSizeId;
  photoUrls?: Record<string, string | undefined>;
}) {
  const t = useTranslations('catalog');
  const { width, height } = LABEL_SIZES[size];
  // Below this there is no room beside the photo for anything but the
  // article — the one thing a label must always carry.
  const compact = height < 30;
  const padding = compact ? 1.5 : 3;
  /*
   * Square, but never more than a third of the width: full height looked
   * right on paper until the article got measured against what was left
   * beside it — on a 70mm label a 31mm photo leaves 30mm of text, which
   * truncates a normal article number. The photo is for recognition, the
   * article is for ordering; neither may eat the other.
   */
  const photoSide = Math.min(height - 2 * padding, width * 0.35);

  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: `repeat(auto-fill, ${width}mm)`,
        justifyContent: 'start',
      }}
    >
      {labelInstances.map((label, i) => {
        const photoUrl = photoUrls?.[label.productId];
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
              flexDirection: 'row',
              alignItems: 'center',
              gap: `${padding}mm`,
              // A label cut in half by a page break is waste paper.
              breakInside: 'avoid',
              pageBreakInside: 'avoid',
            }}
          >
            {photoUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={photoUrl}
                alt=""
                style={{
                  width: `${photoSide}mm`,
                  height: `${photoSide}mm`,
                  flex: `0 0 ${photoSide}mm`,
                  // `contain`, not `cover`: a part cropped square stops
                  // being recognisable, which is the whole point of
                  // putting it on the label.
                  objectFit: 'contain',
                }}
              />
            )}
            <div
              style={{
                minWidth: 0,
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'center',
                gap: compact ? '0.5mm' : '1mm',
              }}
            >
              {label.code && !compact && <div style={{ fontSize: '2.5mm', lineHeight: 1.1 }}>{label.code}</div>}
              {/*
                * Wraps rather than truncates (measured 2026-12-13: on the
                * 38×21 sticker `AL-2040-12` came out as `AL-204…`). An
                * article with characters missing is not an article — two
                * lines of it still fit beside the photo, and a long one
                * breaks mid-token rather than pushing the cell out.
                */}
              <div
                style={{
                  fontSize: compact ? '3.5mm' : '5mm',
                  fontWeight: 700,
                  lineHeight: 1.1,
                  overflow: 'hidden',
                  overflowWrap: 'anywhere',
                  display: '-webkit-box',
                  WebkitLineClamp: 2,
                  WebkitBoxOrient: 'vertical',
                }}
              >
                {label.article}
              </div>
              {label.cell && (
                <div style={{ fontSize: compact ? '2.2mm' : '3mm', lineHeight: 1.1, whiteSpace: 'nowrap', overflow: 'hidden' }}>
                  {t('cell')}: {label.cell}
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
