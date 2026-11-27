import { describe, expect, it } from 'vitest';
import { describeError } from '../../src/i18n/i18n';
import { cookieValue, parseLocale } from '../../src/i18n/locale';
import { ar } from '../../src/i18n/messages.ar';
import { en } from '../../src/i18n/messages.en';
import { toAsciiDigits } from '../../src/lib/digits';
import { parseMajor } from '../../src/lib/money';

/** Every leaf path of a catalogue, with the kind of value it holds. */
function shape(value: unknown, path = ''): string[] {
  if (typeof value === 'function') return [`${path}:fn`];
  if (typeof value === 'string') return [`${path}:string`];
  if (Array.isArray(value)) return [`${path}:array(${value.length})`];
  return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) =>
    shape(v, path ? `${path}.${k}` : k),
  );
}

function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === 'object') return Object.values(value).flatMap(strings);
  return [];
}

describe('portal texts (T-WEB-012)', () => {
  it('Arabic has exactly the keys of English, including the record-typed groups', () => {
    expect(shape(ar).sort()).toEqual(shape(en).sort());
  });

  it('no Arabic text is empty or left in English', () => {
    const latinOnly = /^[\x20-\x7E…–—“”‘’·]+$/;
    // Product names, codes and examples that stay in Latin script on purpose.
    const allowed = new Set(['English']);
    for (const s of strings(ar)) {
      expect(s.trim()).not.toBe('');
      if (!allowed.has(s.trim()) && /[A-Za-z]{3,}/.test(s)) {
        expect(latinOnly.test(s), `looks untranslated: ${s}`).toBe(false);
      }
    }
  });

  it('Arabic plurals follow 1, 2, 3–10 and 11+', () => {
    expect(ar.orders.items(1)).toBe('صنف واحد');
    expect(ar.orders.items(2)).toBe('صنفان');
    expect(ar.orders.items(3)).toBe('3 أصناف');
    expect(ar.orders.items(11)).toBe('11 صنفًا');
    expect(en.orders.items(1)).toBe('1 item');
    expect(en.orders.items(2)).toBe('2 items');
  });

  it('error codes: known codes are translated; unknown ones fall back per language', () => {
    expect(describeError(ar, 'ar', 'INVALID_CREDENTIALS', 'x')).toBe(ar.errors.INVALID_CREDENTIALS);
    expect(describeError(en, 'en', 'INVALID_CREDENTIALS', 'x')).toBe(en.errors.INVALID_CREDENTIALS);
    expect(describeError(en, 'en', 'SOMETHING_NEW', 'API says so')).toBe('API says so');
    // The API's English message never reaches an Arabic screen.
    expect(describeError(ar, 'ar', 'SOMETHING_NEW', 'API says so')).toBe(
      ar.common.unexpected('SOMETHING_NEW'),
    );
  });

  it('Arabic is the default language; only "en" switches it', () => {
    expect(parseLocale(null)).toBe('ar');
    expect(parseLocale('fr')).toBe('ar');
    expect(parseLocale('en')).toBe('en');
    expect(cookieValue('a=1; dp_lang=en; b=2', 'dp_lang')).toBe('en');
    expect(cookieValue('a=1', 'dp_lang')).toBeNull();
  });
});

describe('Arabic keyboard digits', () => {
  it('Arabic-Indic and Persian digits and separators become ASCII', () => {
    expect(toAsciiDigits('١٢٣٤٥٦٧٨٩٠')).toBe('1234567890');
    expect(toAsciiDigits('۱۲۳')).toBe('123');
    expect(toAsciiDigits('١٬٥٠٠٫٥٠')).toBe('1,500.50');
  });

  it('amounts typed in Arabic digits parse like ASCII ones', () => {
    expect(parseMajor('١٬٥٠٠٫٥٠', 2)).toBe('150050');
    expect(parseMajor('٣٫١٢٣', 2)).toBeNull();
  });
});
