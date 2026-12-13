import en from './en.json';
import uk from './uk.json';
import pl from './pl.json';
import de from './de.json';
import { SAME_AS_ENGLISH_ON_PURPOSE } from './same-as-english';

/**
 * Two real defects, both of which shipped to production unnoticed, are the
 * reason this test exists (2026-12-13/14):
 *
 *  - The whole `finance` namespace, every quotation apiError and eight
 *    admin permission labels existed ONLY in uk. A non-Ukrainian user
 *    opening Фінанси saw `finance.title` — the key path, not a word.
 *  - 680 strings across pl/de/en were double-encoded ("Usuń" stored as
 *    "UsuÅ") after UTF-8 was read as Latin-1 somewhere in a bulk edit, and
 *    stayed that way on production for two months.
 *
 * Both are invisible to a type-checker and to every component test, and
 * neither shows up unless somebody actually switches language. So: key
 * parity across all four locales, no mojibake, and no leftover English in
 * pl/de except where the word genuinely is the same.
 */

type Messages = Record<string, unknown>;

function flatten(input: Messages, prefix = '', out: Record<string, string> = {}) {
  for (const [key, value] of Object.entries(input)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object') flatten(value as Messages, path, out);
    else out[path] = String(value);
  }
  return out;
}

const LOCALES = { uk, en, pl, de } as unknown as Record<string, Messages>;
const FLAT: Record<string, Record<string, string>> = Object.fromEntries(
  Object.entries(LOCALES).map(([locale, messages]) => [locale, flatten(messages)]),
);

describe('message catalogues', () => {
  it('carries exactly the same keys in every locale', () => {
    const ukKeys = Object.keys(FLAT.uk).sort();
    for (const locale of ['en', 'pl', 'de']) {
      const missing = ukKeys.filter((key) => !(key in FLAT[locale]));
      const extra = Object.keys(FLAT[locale]).filter((key) => !(key in FLAT.uk)).sort();
      expect({ locale, missing, extra }).toEqual({ locale, missing: [], extra: [] });
    }
  });

  it('has no empty strings', () => {
    for (const [locale, messages] of Object.entries(FLAT)) {
      const empty = Object.entries(messages)
        .filter(([, value]) => value.trim() === '')
        .map(([key]) => key);
      expect({ locale, empty }).toEqual({ locale, empty: [] });
    }
  });

  /**
   * "Ã"/"Å"/"Â" followed by a Latin-1 supplement character is what UTF-8
   * looks like after being read as Latin-1 and re-encoded — the exact shape
   * of the 2026-10-10 corruption. U+FFFD is the other direction: bytes lost
   * outright.
   */
  it('is not double-encoded', () => {
    const MOJIBAKE = /[ÃÅÂ][-¿]/;
    for (const [locale, messages] of Object.entries(FLAT)) {
      const broken = Object.entries(messages)
        .filter(([, value]) => MOJIBAKE.test(value) || value.includes('�'))
        .map(([key, value]) => `${key}: ${value}`);
      expect({ locale, broken }).toEqual({ locale, broken: [] });
    }
  });

  it.each(['pl', 'de'])('has no untranslated English left in %s', (locale) => {
    const untranslated = Object.keys(FLAT.en)
      .filter((key) => FLAT[locale][key] === FLAT.en[key] && /[a-zA-Z]/.test(FLAT.en[key]))
      .filter((key) => !SAME_AS_ENGLISH_ON_PURPOSE.has(`${locale}:${key}`))
      .map((key) => `${key}: ${FLAT.en[key]}`);
    expect(untranslated).toEqual([]);
  });

  /** A stale allow-list entry hides a string that HAS since been translated. */
  it('keeps the same-as-English allow-list free of stale entries', () => {
    const stale = [...SAME_AS_ENGLISH_ON_PURPOSE].filter((entry) => {
      const separator = entry.indexOf(':');
      const locale = entry.slice(0, separator);
      const key = entry.slice(separator + 1);
      return !(key in FLAT.en) || FLAT[locale][key] !== FLAT.en[key];
    });
    expect(stale).toEqual([]);
  });

  /**
   * A {placeholder} present in one language and missing in another renders
   * as a literal brace or drops the value — next-intl will not warn.
   */
  it('uses the same placeholders in every locale', () => {
    const placeholders = (text: string) => [...text.matchAll(/\{(\w+)[^}]*\}/g)].map((m) => m[1]).sort();
    const mismatched: string[] = [];
    for (const key of Object.keys(FLAT.uk)) {
      const expected = placeholders(FLAT.uk[key]).join(',');
      for (const locale of ['en', 'pl', 'de']) {
        const actual = placeholders(FLAT[locale][key] ?? '').join(',');
        if (actual !== expected) {
          mismatched.push(`${locale} ${key}: uk has [${expected}], ${locale} has [${actual}]`);
        }
      }
    }
    expect(mismatched).toEqual([]);
  });
});
