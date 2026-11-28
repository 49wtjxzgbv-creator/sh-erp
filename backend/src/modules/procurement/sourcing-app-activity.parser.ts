/**
 * "там де графа екран має конкретно писати що робиться" (2026-11-28) — the
 * activity page first shipped showing the raw API path (`products/f204d505-…`),
 * which tells a reader nothing. This turns one logged (method, path) pair
 * into a stable `action` key the frontend translates, plus the id of whatever
 * entity it concerned so the caller can resolve a real name for it.
 *
 * Kept as pure functions in their own file, separate from the service, so
 * every route the Mini App actually exposes can be asserted cheaply — the
 * mapping is a long list of special cases and it silently rots the moment
 * `SourcingAppController` grows a route nobody maps here.
 */

/** Matches the API's own ids. Everything in this schema is a uuid, so anything that isn't one is a literal path segment (e.g. the `all` category sentinel). */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `ALL_CATEGORIES_ID` in the Mini App's own service — the synthetic "Всі товари" category, not a real row to look up. */
const ALL_CATEGORIES_SENTINEL = 'all';

export type ActivityEntityType = 'product' | 'assembly' | 'category' | 'candidate';

export interface ParsedActivity {
  /** Stable i18n key suffix, e.g. `productCard` → `procurement.appActivityActions.productCard`. */
  action: string;
  /** Set when the action concerned one specific record, so the service can resolve its real name. */
  entityType?: ActivityEntityType;
  entityId?: string;
  /** Already-human text that needs no lookup — currently only a search term. */
  literalDetail?: string;
}

export function parseActivityPath(method: string | null, rawPath: string): ParsedActivity {
  const [pathOnly, queryString = ''] = rawPath.split('?');
  const segments = pathOnly.split('/').filter((s) => s.length > 0);
  const query = new URLSearchParams(queryString);
  const verb = (method ?? 'GET').toUpperCase();

  if (segments.length === 0) return { action: 'unknown' };

  switch (segments[0]) {
    case 'me':
      // Every app open calls this first and nothing else does, which makes it
      // the one reliable "відкрив застосунок" marker available.
      return { action: 'appOpened' };

    case 'categories':
      if (segments.length === 1) return { action: 'categoryList' };
      if (segments[2] === 'products') {
        return segments[1] === ALL_CATEGORIES_SENTINEL
          ? { action: 'allProducts' }
          : { action: 'categoryProducts', entityType: 'category', entityId: uuidOrUndefined(segments[1]) };
      }
      return { action: 'categoryList' };

    case 'assemblies':
      if (segments.length === 1) return { action: 'assemblyList' };
      if (segments[2] === 'products') {
        return { action: 'assemblyParts', entityType: 'assembly', entityId: uuidOrUndefined(segments[1]) };
      }
      return { action: 'assemblyCard', entityType: 'assembly', entityId: uuidOrUndefined(segments[1]) };

    case 'products':
      return { action: 'productCard', entityType: 'product', entityId: uuidOrUndefined(segments[1]) };

    case 'search': {
      const term = (query.get('q') ?? '').trim();
      return term ? { action: 'search', literalDetail: term } : { action: 'search' };
    }

    case 'suppliers':
      return { action: 'supplierList' };

    case 'candidates':
      if (segments.length === 1) {
        return verb === 'POST' ? { action: 'candidateAdded' } : { action: 'candidateList' };
      }
      if (segments[2] === 'outreach') {
        return { action: 'candidateOutreachUpdated', entityType: 'candidate', entityId: uuidOrUndefined(segments[1]) };
      }
      if (segments[2] === 'outreach-letter') {
        return segments[3] === 'send'
          ? { action: 'outreachLetterSent', entityType: 'candidate', entityId: uuidOrUndefined(segments[1]) }
          : { action: 'outreachLetterGenerated', entityType: 'candidate', entityId: uuidOrUndefined(segments[1]) };
      }
      return { action: 'candidateList' };

    case 'status':
      return { action: 'statusDashboard' };

    case 'translate':
      return { action: 'nameTranslated' };

    case 'notes':
      return { action: 'noteEdited' };

    case 'price-proposals':
      return { action: 'priceProposed' };

    // Removed 2026-11-25 ("забери з додатку аналіз цін") but older rows may
    // still reference it, so it stays mapped rather than rendering as
    // "unknown" to anyone reading back through history.
    case 'price-analysis':
      return { action: 'priceAnalysis' };

    default:
      return { action: 'unknown' };
  }
}

function uuidOrUndefined(segment: string | undefined): string | undefined {
  return segment && UUID_RE.test(segment) ? segment : undefined;
}
