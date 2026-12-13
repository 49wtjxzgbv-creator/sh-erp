'use client';

import { type ReactNode, Suspense, useEffect, useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSearchParams } from 'next/navigation';
import { Printer, ExternalLink } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Avatar, PrintAreaContext } from '@/components/ui/avatar';
import { PdfBranding } from './pdf-branding';

/** DOM id of the empty container AppShellOrPrintPreview.tsx renders for `?print=1` — see PrintAreaInner's portal comment below for why. */
export const PRINT_PREVIEW_ROOT_ID = 'print-preview-root';

/**
 * Shared print scaffolding for every document/label print view (production-
 * readiness pass — see globals.css's `@media print` block for the visibility
 * trick this relies on). Legacy opened a new browser tab and wrote a
 * standalone HTML document into it (`printHtmlInNewWindow_`,
 * JavaScript.html); this renders the printable markup inline in the normal
 * page instead and hides everything else via CSS at print time — same end
 * result (the browser's native print dialog, "Save as PDF" available same
 * as any print), no popup-blocker risk, no re-implementing routing/data
 * fetching inside a `document.write()`'d window.
 *
 * Usage: wrap the print-only markup in `<PrintArea>`, put a
 * `<PrintButton onClick={() => window.print()} />` (or any trigger that
 * ends in a `window.print()` call) somewhere in the normal (non-print) UI.
 *
 * `?print=1` (opened via PreviewButton below, paired with
 * AppShellOrPrintPreview stripping the app chrome for that same query
 * param) makes this render like `@media print` would — visible on screen,
 * not just hidden-until-actually-printing — so a new tab is a real preview
 * of the exact printable markup, not a guess at what printing will show.
 *
 * `printAreaId` query param (2026-09-16 fix — "переглянути" used to show
 * every `<PrintArea>` on the page stacked together, not just the one whose
 * button was clicked): unlike a real print, which manually deactivates
 * every OTHER print area's `print-area--active` class on the live DOM right
 * before `window.print()` (see the class's own header comment), a preview
 * opens a BRAND NEW TAB — a fresh mount where that manual DOM toggle never
 * ran, so every `PrintAreaInner` on the page independently sees
 * `?print=1` and portals into `#print-preview-root` at once. Passing the
 * clicked view's own `printAreaId` through the URL (PreviewButton below)
 * lets each instance check "is this ME" instead of "is `?print=1` set",
 * same end result as the real-print exclusivity but via the URL instead of
 * a DOM mutation, since a fresh tab has no DOM state to mutate yet.
 * Omitting the param (existing callers with no `printAreaId` prop) keeps
 * the original behavior — every print area on the page previews — which is
 * harmless and correct on any page that only ever mounts one.
 */
function usePrintPreviewMode(printAreaId: string): boolean {
  const searchParams = useSearchParams();
  if (searchParams.get('print') !== '1') return false;
  const targetId = searchParams.get('printAreaId');
  return !targetId || targetId === printAreaId;
}

/**
 * "Білий екран" (2026-09-16 real bug, found live in the browser): `?print=1`
 * opens a FRESH page load, and a `<PrintArea>` sitting inside a
 * `CollapsibleCard`/any other collapsed-by-default container never even
 * MOUNTS there — the container's own React state resets to its default
 * (collapsed) on this brand new mount, unaware the URL says "print". A
 * caller wrapping its own `<PrintArea>` in something collapsible must force
 * itself open when this returns true (e.g. `defaultOpen={defaultOpen ||
 * useIsPrintPreview()}`), or preview mode has nothing to portal at all.
 * Unlike `usePrintPreviewMode` above, this is NOT scoped to one
 * `printAreaId` — a container has no way to know in advance which specific
 * print area (if any) is nested inside it, so it only needs "is this page
 * in preview mode AT ALL," not "is it MY print area specifically."
 */
export function useIsPrintPreview(): boolean {
  const searchParams = useSearchParams();
  return searchParams.get('print') === '1';
}

function PrintAreaInner({
  children,
  printAreaId,
  className,
  portal,
}: {
  children: ReactNode;
  printAreaId: string;
  className?: string;
  portal?: boolean;
}) {
  const isPreview = usePrintPreviewMode(printAreaId);
  const [portalTarget, setPortalTarget] = useState<Element | null>(null);

  // Real gap found and fixed here (2026-08-24): `?print=1` opens the SAME
  // route, so this div used to render right in place, in the middle of the
  // full normal page's DOM — hiding the rest of that page via a CSS
  // visibility trick (and escaping this div from it via `position:
  // absolute`) turned out to be unreliable across browsers for scrolling
  // (side columns cut off on mobile, bottom rows cut off on desktop —
  // absolutely-positioned content's contribution to a scroll container's
  // scrollable overflow is spec-defined but inconsistent in practice). A
  // portal sidesteps the whole problem: in preview mode this renders into
  // `#print-preview-root` (AppShellOrPrintPreview.tsx), a plain empty div
  // that sits OUTSIDE the (now `display:none`-wrapped) normal page — so
  // this becomes a completely ordinary, normally-flowed, normally-
  // scrollable block, no CSS trickery required at all.
  useEffect(() => {
    if (isPreview) {
      setPortalTarget(document.getElementById(PRINT_PREVIEW_ROOT_ID));
      return;
    }
    /*
     * `portal` for a print area whose natural place in the page sits
     * under a `print:hidden`/`no-print` ancestor (2026-12-13 — "кнопка
     * друкувати там не працює"): its buttons belong in a header that is
     * hidden at print time, and `display: none` on an ancestor hides the
     * print area with it, so the sheet came out blank. Rendering into
     * <body> puts it outside anything that can hide it.
     */
    setPortalTarget(portal ? document.body : null);
  }, [isPreview, portal]);

  const content = (
    <div
      data-print-area-id={printAreaId}
      className={`print-area print-area--active print:block ${isPreview ? 'block' : 'hidden'} ${className ?? ''}`}
    >
      <PrintAreaContext.Provider value={true}>
        <PdfBranding>{children}</PdfBranding>
      </PrintAreaContext.Provider>
    </div>
  );

  if (isPreview) {
    return portalTarget ? createPortal(content, portalTarget) : null;
  }
  return portalTarget ? createPortal(content, portalTarget) : content;
}

/**
 * `printAreaId` (real regression, 2026-08-25): a page can host more than one
 * `<PrintArea>` at once (e.g. production/[id]/page.tsx's assembly-spec AND
 * pick-list prints) — `@media print`'s visibility trick used to target every
 * `.print-area` unconditionally, so printing ONE made BOTH visible and
 * `position: absolute`, stacking two full documents exactly on top of each
 * other. Every print area now starts marked `print-area--active` (so a
 * single-print-view page, and a bare Ctrl+P with no button ever clicked,
 * both work exactly as before); `usePrintOptions` (print-options.tsx) only
 * deactivates every OTHER print area right before firing `window.print()`
 * itself, when a specific view's own "Друкувати" was actually clicked.
 * Optional — a caller with no `usePrintOptions` (PrintButton-only views:
 * dashboard/catalog/planner pages, product-labels-dialog.tsx) falls back to
 * its own stable per-instance id, which is never deactivated by anything
 * since it's the only print area on its page.
 */
export function PrintArea({
  children,
  printAreaId,
  className,
  portal,
}: {
  children: ReactNode;
  printAreaId?: string;
  /** Extra class on the print area itself — `print-area--labels` (globals.css) drops the 12mm document padding for a sheet of stickers. */
  className?: string;
  /** Render into <body> instead of in place — required when this sits under an ancestor that `print:hidden` removes at print time. */
  portal?: boolean;
}) {
  const fallbackId = useId();
  const resolvedId = printAreaId ?? fallbackId;
  return (
    <Suspense
      fallback={
        <div data-print-area-id={resolvedId} className={`print-area print-area--active hidden print:block ${className ?? ''}`}>
          <PrintAreaContext.Provider value={true}>
            <PdfBranding>{children}</PdfBranding>
          </PrintAreaContext.Provider>
        </div>
      }
    >
      <PrintAreaInner printAreaId={resolvedId} className={className} portal={portal}>
        {children}
      </PrintAreaInner>
    </Suspense>
  );
}

export function PrintButton({ label, className, disabled }: { label: string; className?: string; disabled?: boolean }) {
  return (
    <Button type="button" variant="outline" size="sm" className={className} disabled={disabled} onClick={() => window.print()}>
      <Printer className="mr-2 h-4 w-4" />
      {label}
    </Button>
  );
}

/**
 * "воно відкриває в новому вікні типу як в додатку і тоді пише те що
 * скидав [ERR_CONNECTION_CLOSED]" (2026-10-29) — on a machine with SH ERP
 * installed as a desktop/PWA app, Chrome's Link Capturing intercepts a
 * plain `window.open(url, '_blank', 'noopener')` to an in-scope URL and
 * hands it to the installed app's own chromeless window instead of a
 * normal tab; confirmed live via nginx access logs — the exact moment the
 * user clicked showed FOUR aborted connections from their IP (`"-" 000 0`,
 * opened then immediately dropped, no request ever sent) right as that
 * handoff happened. The manifest's own `capture_links: 'none'` (manifest.ts)
 * is the correct long-term fix but only takes effect once Chrome re-reads
 * the manifest for an ALREADY-installed app, which isn't immediate. Passing
 * explicit popup window features (width/height/position, no `menubar`/
 * `toolbar`/etc.) makes Chrome open a genuine popup-type window rather than
 * a tab-like navigation — Link Capturing only intercepts the latter, so
 * this sidesteps the whole mechanism regardless of when the manifest change
 * actually lands for a given installed app.
 */
export function openInPopup(url: string) {
  const width = Math.min(1100, window.screen.availWidth - 80);
  const height = Math.min(900, window.screen.availHeight - 80);
  const left = Math.max(0, Math.round((window.screen.availWidth - width) / 2));
  const top = Math.max(0, Math.round((window.screen.availHeight - height) / 2));
  window.open(url, '_blank', `noopener,width=${width},height=${height},left=${left},top=${top}`);
}

/**
 * Opens THIS same page with `?print=1` in a new tab — see PrintArea's own
 * comment for why this reuses the current route instead of a separate
 * print-preview route. `printAreaId` (optional, same id passed to the
 * matching `<PrintArea printAreaId={...}>`) scopes the preview to just that
 * one print area on a page hosting several — see usePrintPreviewMode's own
 * header comment. Omit it on a page with only one print area; harmless
 * either way.
 */
export function PreviewButton({ className, printAreaId }: { className?: string; printAreaId?: string }) {
  const tp = useTranslations('print');
  function openPreview() {
    const url = new URL(window.location.href);
    url.searchParams.set('print', '1');
    if (printAreaId) url.searchParams.set('printAreaId', printAreaId);
    else url.searchParams.delete('printAreaId');
    openInPopup(url.toString());
  }
  return (
    <Button type="button" variant="outline" size="sm" className={className} onClick={openPreview}>
      <ExternalLink className="mr-2 h-4 w-4" />
      {tp('previewAction')}
    </Button>
  );
}

/** Shared header block every printed document uses — company name placeholder, document title, generation timestamp. Legacy's equivalent pulled a per-company logo from Settings; that's deferred here (see frontend/README's "Known gap: pre-login branding images" — the authenticated-shell logo isn't wired in yet either), so this prints a plain text title only, disclosed rather than faking a logo. `photoUrl` is unrelated to that gap — it's the printed document's own subject photo (e.g. the assembly being specified), not a company logo. */
export function PrintDocumentHeader({ title, subtitle, photoUrl }: { title: string; subtitle?: string; photoUrl?: string }) {
  return (
    <div className="mb-4 flex items-start gap-4 border-b border-black pb-2">
      {photoUrl && <Avatar src={photoUrl} size="xl" zoomable={false} className="rounded-none" />}
      <div>
        <h1 className="text-lg font-bold">{title}</h1>
        {subtitle && <p className="text-sm">{subtitle}</p>}
        <p className="text-xs text-gray-600">{new Date().toLocaleString()}</p>
      </div>
    </div>
  );
}
