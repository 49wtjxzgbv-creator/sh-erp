import type { Product } from '@prisma/client';

/** One extracted/candidate BOM line, fuzzy-matched against the company's real catalog. Shared response shape across every extraction source (AI-read drawing, STEP assembly structure) — a reviewer doesn't need to know which source produced a given line. */
export interface MatchedBomLine {
  rawName: string;
  qty: number;
  dimensions: string | null;
  matched: boolean;
  article: string;
  matchedName: string;
  productId: string;
  /** Розкрій (2026-10-31): structured bounding-box numbers from the STEP path only — null for the PDF/AI path (free-text `dimensions` only, unreliable to parse). Lets the review page prefill cutLengthCm/cutWidthCm when the matched/created product has a ProductCuttingSpec. */
  lengthCm: number | null;
  widthCm: number | null;
  /** Irregular-shape nesting (2026-11-01): the part's real contour, STEP path only — null when unavailable (PDF/AI path, or a curved/non-flat STEP part with no clean planar face). Saved verbatim as AssemblyComponent.cutShapePolygon when present. */
  shapePolygon: { outerCm: [number, number][]; holesCm: [number, number][][] } | null;
}

/**
 * Exact-then-substring case-insensitive match against a company's Product
 * catalog — extracted from `AiService.recognizeInvoice`'s original inline
 * logic (2026-10-31) so the new drawing/STEP BOM-extraction paths reuse the
 * identical matching behavior instead of a third copy. `recognizeInvoice`
 * itself is left as-is (out of scope for this change) but could adopt this
 * helper later.
 *
 * "не розпізнає все з чого складається ... покращити підбір — шукати і за
 * артикулом, не лише за назвою" (2026-11-18) — a STEP file's own part
 * names routinely ARE the article number (CAD software has no separate
 * "name" field most shops bother filling in), so article is checked
 * first, both exact and substring, before falling back to the
 * name-only checks this already had.
 *
 * 2026-12-08: the substring-on-article rule now requires a whole-token
 * hit and an article of more than three characters, and articles are
 * compared with leading zeros normalised. See `containsAsWholeToken` for
 * the live false positive that forced this — it was putting a spirit
 * level into a conveyor's parts list.
 */
/**
 * An article found INSIDE a longer string only counts when it stands on
 * its own — bounded by a non-alphanumeric on both sides, or by the ends of
 * the string.
 *
 * Without this, a short article matches as a coincidental digit run.
 * Measured on live data 2026-12-08: article `0020` ("Правило будівельне
 * 2,5" — a builder's spirit level) matched the CAD part
 * "K00207-Außen-Sicherungsring 15x1", because "0020" sits inside
 * "K00207". The catalogue has a dozen articles of three or four
 * characters (`001`, `002`, `447`, `477`, `9033`…), every one of them a
 * loaded gun pointed at any name containing those digits — and the result
 * is a wrong part silently entering a specification someone then orders
 * from.
 *
 * The previous guard tested the length of the QUERY, not of the article,
 * so it never protected against this at all.
 */
function containsAsWholeToken(haystack: string, needle: string): boolean {
  if (needle.length === 0) return false;
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(needle, from);
    if (at === -1) return false;
    const before = at === 0 ? '' : haystack[at - 1];
    const after = at + needle.length >= haystack.length ? '' : haystack[at + needle.length];
    const bounded = !/[a-z0-9äöüß]/i.test(before) && !/[a-z0-9äöüß]/i.test(after);
    if (bounded) return true;
    from = at + 1;
  }
}

/** Articles in this catalogue are zero-padded inconsistently — the same part is `004604` in the catalogue and `4604` in CAD, or `000447` and `447`. Comparing them with the padding stripped is what makes those the same part rather than two. */
function normaliseArticle(article: string): string {
  const trimmed = article.trim().toLowerCase();
  return /^\d+$/.test(trimmed) ? trimmed.replace(/^0+/, '') || '0' : trimmed;
}

export function matchProductByName(rawName: string, products: Product[]): Product | undefined {
  const rawLower = rawName.trim().toLowerCase();
  if (rawLower.length === 0) return undefined;
  const rawArticle = normaliseArticle(rawLower);

  let match = products.find((p) => p.article.toLowerCase() === rawLower || normaliseArticle(p.article) === rawArticle);
  if (!match) {
    match = products.find((p) => p.name.toLowerCase() === rawLower);
  }
  if (!match) {
    // Longest article first: when a name contains both "0020" and
    // "K00207" as whole tokens, the more specific one is the right answer.
    match = [...products]
      .sort((a, b) => b.article.length - a.article.length)
      .find((p) => {
        const article = p.article.toLowerCase();
        if (article.length <= 3) return false;
        // Both directions, both bounded: the article can sit inside the CAD
        // name ("263853-Tragrolle…"), or the CAD name can be the stem of a
        // longer article ("435981" → "435981-REV2").
        return (
          containsAsWholeToken(rawLower, article) ||
          containsAsWholeToken(rawLower, normaliseArticle(article)) ||
          (rawLower.length > 3 && containsAsWholeToken(article, rawLower))
        );
      });
  }
  if (!match) {
    match = products.find((p) => {
      const name = p.name.toLowerCase();
      return name.length > 3 && rawLower.length > 3 && (name.includes(rawLower) || rawLower.includes(name));
    });
  }
  return match;
}

export function toMatchedBomLine(
  rawName: string,
  qty: number,
  dimensions: string | null,
  products: Product[],
  lengthCm: number | null = null,
  widthCm: number | null = null,
  shapePolygon: { outerCm: [number, number][]; holesCm: [number, number][][] } | null = null,
): MatchedBomLine {
  const match = matchProductByName(rawName, products);
  return {
    rawName,
    qty,
    dimensions,
    matched: !!match,
    article: match ? match.article : '',
    matchedName: match ? match.name : '',
    productId: match ? match.id : '',
    lengthCm,
    widthCm,
    shapePolygon,
  };
}
