import { assignPartHues, shouldTintParts } from './part-colors';

/** Every case below is a real production model, read out of its GLB's material table on 2026-12-08. */
describe('shouldTintParts', () => {
  it('tints 456066 — 227 materials, all of them the same steel blue', () => {
    expect(shouldTintParts(1, 227)).toBe(true);
  });

  it('tints a model whose few materials cannot possibly separate its parts (Grundgestell_SWT: 5 over 730)', () => {
    expect(shouldTintParts(5, 730)).toBe(true);
  });

  it('leaves a model somebody actually coloured alone (Attachment frame/SWT: 12 colours, 12 parts)', () => {
    expect(shouldTintParts(12, 12)).toBe(false);
  });

  it('leaves an empty scene alone instead of dividing by zero', () => {
    expect(shouldTintParts(0, 0)).toBe(false);
  });
});

describe('assignPartHues', () => {
  it('gives every instance of one named part the same hue', () => {
    const [washers] = assignPartHues([{ nodeName: 'Nordlock-NL8_Nordlock-NL8', meshCount: 26 }]);
    expect(washers).toHaveLength(26);
    expect(new Set(washers).size).toBe(1);
  });

  it('gives different named parts different hues', () => {
    const [[a], [b], [c]] = assignPartHues([
      { nodeName: '263853-Tragrolle D=40mm', meshCount: 1 },
      { nodeName: '004400-SK Schraube M8x16 DIN933', meshCount: 1 },
      { nodeName: 'ISO 4017 - M8 x 30-Nzn', meshCount: 1 },
    ]);
    expect(new Set([a, b, c]).size).toBe(3);
  });

  /**
   * The case this file exists for. 23 of the 60 production models name
   * every part "Твердое тело1" — colouring by name there would hand the
   * whole assembly a single colour and change nothing on screen.
   */
  it('colours a placeholder-named part per mesh, so an unnamed model still separates', () => {
    const [solids] = assignPartHues([{ nodeName: 'Твердое тело1', meshCount: 130 }]);
    expect(solids).toHaveLength(130);
    expect(new Set(solids).size).toBe(130);
  });

  it('keeps consecutive hues far apart rather than walking the circle in small steps', () => {
    const hues = assignPartHues(Array.from({ length: 6 }, (_, i) => ({ nodeName: `part-${i}`, meshCount: 1 }))).map(([h]) => h);
    for (let i = 1; i < hues.length; i++) {
      const gap = Math.abs(hues[i] - hues[i - 1]);
      expect(Math.min(gap, 360 - gap)).toBeGreaterThan(60);
    }
  });

  it('is deterministic — the same model always colours the same way', () => {
    const parts = [
      { nodeName: 'Твердое тело1', meshCount: 2 },
      { nodeName: '435959', meshCount: 3 },
    ];
    expect(assignPartHues(parts)).toEqual(assignPartHues(parts));
  });

  it('stays inside the hue circle', () => {
    const hues = assignPartHues(Array.from({ length: 200 }, (_, i) => ({ nodeName: `p${i}`, meshCount: 1 }))).flat();
    for (const hue of hues) {
      expect(hue).toBeGreaterThanOrEqual(0);
      expect(hue).toBeLessThan(360);
    }
  });

  it('returns nothing for an empty model instead of throwing', () => {
    expect(assignPartHues([])).toEqual([]);
  });
});
