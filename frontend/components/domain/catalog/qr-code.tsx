import qrcode from 'qrcode-generator';

/**
 * A QR code as plain SVG rects, generated synchronously.
 *
 * Synchronous matters: this renders inside a print area, and
 * `usePrintOptions` fires `window.print()` as soon as React Query settles
 * — it has no way to wait on an image that is still being encoded. Every
 * canvas/data-URL QR helper is async; `qrcode-generator` hands back the
 * module matrix during render, so the code is in the DOM before the
 * print dialog can open.
 *
 * Error correction M (~15%): the middle setting, chosen because a label
 * on a warehouse bin collects dust and scuffs but is scanned from a few
 * centimetres away, not across a room.
 */
export function QrCode({ value, sizeMm, className }: { value: string; sizeMm: number; className?: string }) {
  const qr = qrcode(0, 'M');
  qr.addData(value);
  qr.make();

  const count = qr.getModuleCount();
  const rects: string[] = [];
  for (let row = 0; row < count; row += 1) {
    // One rect per horizontal run of dark modules instead of one per
    // module: a 37-module code is 1369 potential rects, and a sheet can
    // carry 55 of them.
    let runStart: number | null = null;
    for (let col = 0; col <= count; col += 1) {
      const dark = col < count && qr.isDark(row, col);
      if (dark && runStart === null) runStart = col;
      if (!dark && runStart !== null) {
        rects.push(`<rect x="${runStart}" y="${row}" width="${col - runStart}" height="1"/>`);
        runStart = null;
      }
    }
  }

  return (
    <svg
      className={className}
      viewBox={`0 0 ${count} ${count}`}
      width={`${sizeMm}mm`}
      height={`${sizeMm}mm`}
      shapeRendering="crispEdges"
      fill="#000"
      style={{ flex: `0 0 ${sizeMm}mm`, background: '#fff' }}
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: rects.join('') }}
    />
  );
}
