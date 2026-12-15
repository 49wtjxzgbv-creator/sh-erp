/**
 * Presentation helper for a CAD part name (2026-12-08).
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
 * This file USED to also pull a leading article out of these names and
 * look it up directly. That was the wrong idea and the user caught it
 * ("на сайті розпізнає, а в додатку ні"): the main ERP already matches
 * CAD names with `matchProductByName`, which also matches by name — so a
 * standard fastener like "ISO 4017 - M8 x 30-Nzn", carrying no article at
 * all, resolves there and did not here. Matching now happens on the
 * backend through that same shared function, and what is left here is
 * purely how a name is DISPLAYED when nothing matched.
 */

/** A leading article followed by `-`/`_`, or a name that is nothing but an article — stripped for display so a row reads "Tragrolle D=40mm" rather than repeating a number the card already shows. */
const LEADING_ARTICLE = /^(K?\d{3,6})(?:[-_.]|$)/;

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

/**
 * A CAD name that identifies nothing: a placeholder the modelling tool
 * wrote because nobody named the solid. "Твердое тело1", "Solid3",
 * "config0", "Компонент1".
 *
 * This is NOT cosmetic. Measured on the live 3.7 m conveyor model: the
 * twelve largest meshes in it — the main frame at 10 004 vertices
 * included — are ALL "Твердое тело1". They are the easiest things to hit
 * with a finger, so even though such parts are only 8% of the model's
 * meshes, most taps land on one. Treating them as ordinary names sent
 * them to the catalogue matcher, which of course found nothing, and the
 * screen answered "Твердое тело1 — немає в каталозі" over and over.
 *
 * THREE WRONG VERSIONS PRECEDED THIS ONE, each written without first
 * reading the names in the actual files:
 *
 *  - `тверд[ео]\s*т[іе]л[оа]` — built for Ukrainian "тверде тіло" and
 *    silently missed the Russian "Твердое тело", which is what the files
 *    actually contain: after "твердо" comes another "е".
 *  - `тверд\w*` — in JavaScript `\w` is ASCII-only, even under the `u`
 *    flag, so it matches no Cyrillic at all.
 *  - `…тв[её]рд\p{L}*\s*т[іеё]л\p{L}*[\s_.-]*\d*$` — allowed only a SPACE
 *    inside the phrase and a single trailing number. Caught 2026-12-08 by
 *    running this over all 60 production models: most of them do not say
 *    "Твердое тело1" at all, they say "Твердое_тело1_14" and "mesh8_1" —
 *    the exporter writes the separator as an underscore and appends an
 *    instance index. So this predicate called them real part names, the
 *    screen never showed its "model has no part names" banner, and a tap
 *    answered "Твердое_тело1_14 — немає в каталозі". Thirteen виробів
 *    looked fully named and were in fact fully unnamed.
 *
 * Hence: separators inside the phrase, not just a space; and a CHAIN of
 * index suffixes, not one number.
 */
const PLACEHOLDER_NAME = /^(solid|body|part|mesh|node|config|sheet|component|компонент|тв[её]рд\p{L}*[\s_.-]*т[іеё]л\p{L}*)([\s_.-]*\d+)*[\s_.-]*$/iu;

/** True when a CAD name actually says which part this is, rather than being a placeholder or empty. */
export function identifiesAPart(name: string): boolean {
  const trimmed = name.trim();
  return trimmed.length > 0 && !PLACEHOLDER_NAME.test(trimmed);
}
