/**
 * Reads a catalogue article out of a CAD part name (2026-12-08).
 *
 * Every rule here comes from the node names of a REAL converted assembly
 * (456066, a 3.7 m conveyor: 227 parts, 48 distinct), not from a guess at
 * what CAD exports look like. The four shapes actually present:
 *
 *   "263853-Tragrolle D=40mm EL=166mm Stahl vz glatt Feder"  article-dash
 *   "017751-Nutenstein M8-mk Lasche 2-50_017751"             article-dash, repeated at the end
 *   "K00207-Außen-Sicherungsring 15x1_K00207"                K-prefixed fastener article
 *   "K00073_ISO 4762 M6 x 16 - 16Nzn"                        K-prefixed, underscore
 *   "435959"                                                 bare article, no description
 *   "ISO 4017 - M8 x 30-Nzn_ISO 4017 - M8 x 30-Nzn"          NO article — a standard fastener
 *
 * That last shape is ~18 of the 48 and is the reason this returns null
 * rather than trying harder. A standard-fastener node names its STANDARD,
 * not a part number, and several different catalogue products can satisfy
 * the same standard and size. Guessing one of them would put a specific
 * wrong article in front of someone whose next action is to order it.
 * Unmatched is a fine answer; wrong is not.
 */

/**
 * A leading article followed by `-`/`_`, or a name that is nothing but an
 * article. Articles in this catalogue are 4–6 digits, optionally prefixed
 * `K` for fasteners (verified against the live data: 231 six-digit, 43
 * K-prefixed, 19 of other digit lengths).
 *
 * Anchored at the start on purpose. A trailing "_017751" is a repeat of
 * the same article, but a trailing number is far more often a LENGTH
 * ("...Lasche 2-50") or a quantity, and reading those as articles would
 * resolve real products that have nothing to do with the part.
 */
const LEADING_ARTICLE = /^(K?\d{3,6})(?:[-_.]|$)/;

export function articleFromCadName(nodeName: string): string | null {
  const match = LEADING_ARTICLE.exec(nodeName.trim());
  return match ? match[1] : null;
}

/**
 * The human-readable half of a CAD name, for parts with no catalogue
 * match — "263853-Tragrolle D=40mm…" reads better as "Tragrolle D=40mm…",
 * and a standard fastener's name is already its own description.
 *
 * CAD exporters frequently emit "X_X" (the part name repeated either side
 * of an underscore, as in "Nordlock-NL8_Nordlock-NL8"); showing that twice
 * looks like a rendering bug, so an exact repeat is collapsed.
 */
export function describeCadName(nodeName: string): string {
  const trimmed = nodeName.trim();
  const withoutArticle = trimmed.replace(LEADING_ARTICLE, '').trim() || trimmed;

  const underscore = withoutArticle.lastIndexOf('_');
  if (underscore > 0) {
    const left = withoutArticle.slice(0, underscore).trim();
    const right = withoutArticle.slice(underscore + 1).trim();
    if (left === right && left.length > 0) return left;
    // "...Lasche 2-50_017751" — a trailing repeat of the article this name
    // already started with. Drop it; it tells the reader nothing twice.
    if (/^K?\d{3,6}$/.test(right)) return left;
  }
  return withoutArticle;
}
