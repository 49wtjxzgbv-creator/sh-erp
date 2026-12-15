import { identifiesAPart } from './cad-part-name';

/**
 * Which colour each mesh of an assembly gets in the 3D explorer
 * (2026-12-08 — "вона вся однокольорова і все зливається бо всі деталі
 * одного кольору").
 *
 * The GLB our STEP converter writes carries no materials at all: OCCT
 * hands over geometry, `step-convert-child.js` creates a node per solid,
 * and the viewer's lights are the only thing giving the result shape. On a
 * 3.7 m conveyor that reads as one grey mass — the joints, the rollers and
 * the frame all the same tone, with no edge where one part ends and the
 * next begins.
 *
 * Two rules, and the second is the one that matters:
 *
 *  - Every instance of the SAME named part shares one colour. All 26
 *    Nordlock washers being one colour is information, not a limitation:
 *    it is also how a tap groups them (one tap highlights every instance),
 *    so colour and selection tell the same story.
 *  - A part whose name is a placeholder gets a colour PER MESH. In a model
 *    where 130 different parts are all called "Твердое тело1", colouring
 *    by name would paint the whole thing one colour — exactly the problem
 *    this exists to fix — and those are the models that need separation
 *    most, since nothing else distinguishes the parts there.
 *
 * Hues are walked by the golden angle rather than spread evenly over the
 * circle, because the part count is not known in advance per model and
 * 137.5° keeps ANY prefix of the sequence well separated — neighbours in
 * the sequence are never neighbours in hue.
 */
const GOLDEN_ANGLE_DEGREES = 137.508;

/**
 * Below this share of distinct colours per mesh, the model's own materials
 * are not telling the parts apart and tinting takes over.
 *
 * The number comes from reading the materials of all 60 production models
 * (2026-12-08). The shapes that exist:
 *
 *  - 456066: 227 materials for 227 parts — and every one of them the same
 *    steel blue, `[0.59, 0.64, 0.85, 1]`. A material per part that is not a
 *    colour per part, which is exactly what "вона вся однокольорова"
 *    describes. Share 1/227.
 *  - Grundgestell_SWT 3480: 5 materials over 730 parts. Share ~0.007.
 *  - Attachment frame/SWT: 12 materials over 12 parts, genuinely different
 *    colours — somebody coloured that model on purpose. Share 1.0.
 *
 * So the test has to be on distinct COLOURS, never on material count, and
 * half is a wide moat between the two populations measured.
 */
const OWN_COLOUR_COVERAGE = 0.5;

/**
 * Whether to paint the parts ourselves, or leave the colours the model
 * arrived with. Tinting a model whose author coloured it deliberately would
 * throw away real information; leaving one flat grey mass alone throws away
 * the whole point of the screen.
 */
export function shouldTintParts(distinctColours: number, meshCount: number): boolean {
  if (meshCount === 0) return false;
  return distinctColours < meshCount * OWN_COLOUR_COVERAGE;
}

/** One part as the explorer knows it: its CAD name, and how many copies of it sit in the scene. */
export interface PartForColoring {
  nodeName: string;
  meshCount: number;
}

/** Hue (degrees, 0–360) per mesh, grouped per part in the order given. */
export function assignPartHues(parts: PartForColoring[]): number[][] {
  let taken = 0;
  const nextHue = () => (taken++ * GOLDEN_ANGLE_DEGREES) % 360;

  return parts.map((part) => {
    if (identifiesAPart(part.nodeName)) {
      const hue = nextHue();
      return Array.from({ length: part.meshCount }, () => hue);
    }
    return Array.from({ length: part.meshCount }, () => nextHue());
  });
}

/**
 * Saturation and lightness every tinted part is painted at — only the hue
 * varies between parts. Shared (2026-12-15 — "щоб на сайті 3д моделі
 * виробів також були кольорові як і в вебзастосунку телеграм") so the
 * Mini App explorer and the main ERP's `Step3DViewer` paint the same
 * model identically: same part order in, same hue sequence out, same
 * tone. A part the user learned to recognize by colour in Telegram has
 * to be that colour on the site too, otherwise the colour stops being
 * information and becomes decoration.
 *
 * Kept well off full saturation on purpose: the point is to find the seam
 * between two parts, not to turn a machine into a toy, and the picked part
 * has to stay obvious — the explorer's HIGHLIGHT_COLOR is a fully
 * saturated blue with emissive on top, which only reads as "selected" if
 * nothing else in the scene shouts as loudly. These also sit under the
 * viewers' tone mapping and ambient reflection, where fully saturated
 * hues read as toy plastic rather than painted or anodized metal.
 */
export const PART_SATURATION = 0.42;
export const PART_LIGHTNESS = 0.56;
