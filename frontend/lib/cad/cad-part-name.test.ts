import { describeCadName, identifiesAPart } from './cad-part-name';

/**
 * Every input below is a VERBATIM node name from a real converted
 * assembly (456066 — a 3.7 m conveyor, 227 parts, 48 distinct), read out
 * of the production GLB. They are not invented examples: the whole risk in
 * this file is that a plausible-looking rule quietly resolves the wrong
 * article, and only real names can catch that.
 */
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

/**
 * Placeholder detection. Every "should be rejected" string below was read
 * out of a real production model; the "should be kept" ones are real part
 * names from the same files. Two earlier versions of this predicate were
 * written without a test and both silently failed on the single most
 * common placeholder in this company's models.
 */
describe('identifiesAPart', () => {
  it.each([
    'Твердое тело1',
    'Твердое тело',
    'Твердое тело_7',
    'Тверде тіло 2',
    'Твёрдое тело3',
    // The shapes the exporter ACTUALLY writes, read out of the production
    // models on 2026-12-08 — underscore instead of a space inside the
    // phrase, and an instance index chained onto the end. The previous
    // version of this predicate accepted all of these as real part names.
    'Твердое_тело1',
    'Твердое_тело1_14',
    'Твердое_тело2_1',
    'Твердое_тело1_264',
    'mesh0',
    'mesh8_1',
    'mesh37',
    'Solid1',
    'Body',
    'Part 12',
    'Component',
    'Компонент1',
    'config0',
    'sheet0',
    '',
    '   ',
  ])('rejects the placeholder %j', (name) => {
    expect(identifiesAPart(name)).toBe(false);
  });

  it.each([
    '004400-SK Schraube M8x16 DIN933',
    'Nordlock-NL8_Nordlock-NL8',
    'ISO 4017 - M8 x 30-Nzn',
    '263853-Tragrolle D=40mm EL=166mm Stahl vz glatt Feder',
    '435959',
    // Real names that merely START like a placeholder must survive.
    'Bodyguard 5',
    'Partition-A1',
    'Solid-Carbide-Fräser 8mm',
    // The index-chain rule must not swallow a name that carries real words
    // after the number — only trailing indices make a placeholder.
    'Mesh 4 Filter',
    'Part 12 Halter',
    '017751-Nutenstein M8-mk Lasche 2-50_017751',
  ])('keeps the real part name %j', (name) => {
    expect(identifiesAPart(name)).toBe(true);
  });
});
