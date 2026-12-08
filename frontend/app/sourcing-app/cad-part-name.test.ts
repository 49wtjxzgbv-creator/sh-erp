import { articleFromCadName, describeCadName } from './cad-part-name';

/**
 * Every input below is a VERBATIM node name from a real converted
 * assembly (456066 — a 3.7 m conveyor, 227 parts, 48 distinct), read out
 * of the production GLB. They are not invented examples: the whole risk in
 * this file is that a plausible-looking rule quietly resolves the wrong
 * article, and only real names can catch that.
 */
describe('articleFromCadName', () => {
  it('reads a leading article followed by a dash', () => {
    expect(articleFromCadName('263853-Tragrolle D=40mm EL=166mm Stahl vz glatt Feder')).toBe('263853');
    expect(articleFromCadName('004400-SK Schraube M8x16 DIN933')).toBe('004400');
  });

  it('reads a K-prefixed fastener article, with either separator', () => {
    expect(articleFromCadName('K00207-Außen-Sicherungsring 15x1_K00207')).toBe('K00207');
    expect(articleFromCadName('K00073_ISO 4762 M6 x 16 - 16Nzn')).toBe('K00073');
  });

  it('reads a name that is nothing but an article', () => {
    expect(articleFromCadName('435959')).toBe('435959');
    expect(articleFromCadName('456101')).toBe('456101');
  });

  it('reads an article followed by an underscore', () => {
    expect(articleFromCadName('209066_Nordlock-NL5')).toBe('209066');
    expect(articleFromCadName('435981_entspannt')).toBe('435981');
  });

  /**
   * ~18 of the 48 distinct parts in that model are standard fasteners
   * named by their STANDARD, not a part number. Several catalogue products
   * can satisfy one standard+size, so resolving these to "the nearest
   * match" would put a specific wrong article in front of someone whose
   * next action is to order it.
   */
  it('returns null for a standard fastener, rather than guessing', () => {
    expect(articleFromCadName('ISO 4017 - M8 x 30-Nzn_ISO 4017 - M8 x 30-Nzn')).toBeNull();
    expect(articleFromCadName('Nordlock-NL8_Nordlock-NL8')).toBeNull();
    expect(articleFromCadName('DIN 7349-8.4-Stzn_DIN 7349-8.4-Stzn')).toBeNull();
    expect(articleFromCadName('Washer ISO 7089 - 6zn_Washer ISO 7089 - 6zn')).toBeNull();
    expect(articleFromCadName('ISO - 4032 - M8 - D - Nzn_ISO - 4032 - M8 - D - Nzn')).toBeNull();
  });

  /** A trailing number is far more often a length or a quantity than an article — "Lasche 2-50" is 50mm, not product 50. */
  it('never reads an article out of the middle or end of a name', () => {
    expect(articleFromCadName('Nutenstein M8-mk Lasche 2-50')).toBeNull();
    expect(articleFromCadName('Tragrolle D=40mm EL=166mm')).toBeNull();
  });
});

describe('describeCadName', () => {
  it('drops the leading article, leaving the description', () => {
    expect(describeCadName('263853-Tragrolle D=40mm EL=166mm Stahl vz glatt Feder')).toBe('Tragrolle D=40mm EL=166mm Stahl vz glatt Feder');
  });

  it('collapses the "X_X" repeat CAD exporters emit', () => {
    expect(describeCadName('Nordlock-NL8_Nordlock-NL8')).toBe('Nordlock-NL8');
    expect(describeCadName('ISO 4017 - M8 x 30-Nzn_ISO 4017 - M8 x 30-Nzn')).toBe('ISO 4017 - M8 x 30-Nzn');
  });

  it('drops a trailing repeat of the article the name already started with', () => {
    expect(describeCadName('017751-Nutenstein M8-mk Lasche 2-50_017751')).toBe('Nutenstein M8-mk Lasche 2-50');
    expect(describeCadName('K00207-Außen-Sicherungsring 15x1_K00207')).toBe('Außen-Sicherungsring 15x1');
  });

  /** A name that is ONLY an article has no description to fall back to — returning an empty string would render as a blank row. */
  it('keeps the article when there is nothing else in the name', () => {
    expect(describeCadName('435959')).toBe('435959');
  });

  it('leaves a name with no article untouched', () => {
    expect(describeCadName('263865-Schiebestück  90x40x167')).toBe('Schiebestück  90x40x167');
  });
});
