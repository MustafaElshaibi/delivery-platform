import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { describeError } from '../../src/i18n/i18n';
import { cookieValue, parseLocale } from '../../src/i18n/locale';
import { ar } from '../../src/i18n/messages.ar';
import { en } from '../../src/i18n/messages.en';
import { ARABIC_POLICY_TEXTS, policyTexts } from '../../src/i18n/policy-texts';
import { formatAge, formatDistance } from '../../src/lib/delivery-labels';
import { toMinor } from '../../src/lib/money';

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

describe('console texts (T-WEB-010)', () => {
  it('Arabic has exactly the keys of English, including the record-typed groups', () => {
    expect(shape(ar).sort()).toEqual(shape(en).sort());
  });

  it('no Arabic text is left in English (unit symbols may be empty)', () => {
    // Names that Arabic keeps: the other language, and the programs a file opens in.
    const names = ['English', 'CSV', 'Excel', 'Word', 'PDF', 'Letter'];
    const latinOnly = /^[\x20-\x7E…–—“”‘’·→]+$/;
    for (const s of strings(ar)) {
      if (s === '') continue;
      if (!names.includes(s.trim()) && /[A-Za-z]{3,}/.test(s)) {
        expect(latinOnly.test(s), `looks untranslated: ${s}`).toBe(false);
      }
    }
  });

  it('error codes: known codes are translated; details are appended where they help', () => {
    expect(describeError(ar, 'ar', { code: 'FORBIDDEN', message: 'x' })).toBe(ar.errors.FORBIDDEN);
    expect(describeError(en, 'en', { code: 'NEW_CODE', message: 'API text' })).toBe('API text');
    expect(describeError(ar, 'ar', { code: 'NEW_CODE', message: 'API text' })).toBe(
      ar.common.unexpected('NEW_CODE'),
    );
    expect(
      describeError(ar, 'ar', {
        code: 'MARKET_NOT_READY',
        message: 'x',
        details: [{ issue: 'cashLimit' }, { issue: 'deliveryFee' }],
      }),
    ).toBe(`${ar.errors.MARKET_NOT_READY} cashLimit; deliveryFee`);
  });

  it('Arabic is the default language; only "en" switches it', () => {
    expect(parseLocale(undefined)).toBe('ar');
    expect(parseLocale('en')).toBe('en');
    expect(cookieValue('dp_lang=en', 'dp_lang')).toBe('en');
  });

  it('ages and distances read naturally in both languages', () => {
    const now = Date.parse('2026-11-27T12:00:00Z');
    const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
    expect(formatAge(en, ago(0), now)).toBe('less than a minute');
    expect(formatAge(en, ago(125), now)).toBe('2 h 5 min');
    expect(formatAge(ar, ago(125), now)).toBe('2 س 5 د');
    expect(formatAge(ar, ago(60 * 24 * 3), now)).toBe('3 أيام');
    expect(formatDistance(ar, 2400)).toBe('2.4 كم');
    expect(formatDistance(en, null)).toBe('no location yet');
  });

  it('amounts typed with Arabic digits are read exactly', () => {
    expect(toMinor('١٬٠٠٠٫٥٠', 2)).toBe('100050');
    expect(toMinor('٣٫١٢٣', 2)).toBeNull();
  });
});

describe('policy texts', () => {
  // The API's registry is the list of policies; every one of them (and every field) has Arabic.
  const registry = readFileSync(
    resolve(__dirname, '../../../api/src/modules/configuration/domain/policy-registry.ts'),
    'utf8',
  );
  // Policies built by a helper (the settlement schedules) share one field list, declared once.
  const helperKeys = [...registry.matchAll(/^\s+'([a-z_.]+)': \w+Policy\(/gm)].map((m) => m[1]!);
  const keys = [
    ...[...registry.matchAll(/^\s+key: '([a-z_.]+)'/gm)].map((m) => m[1]!),
    ...helperKeys,
  ];
  const fields = [...registry.matchAll(/name: '([A-Za-z]+)'/g)].map((m) => m[1]!);

  it('every policy of the API registry has Arabic texts for itself and each field', () => {
    expect(keys.length).toBeGreaterThanOrEqual(9);
    expect(Object.keys(ARABIC_POLICY_TEXTS).sort()).toEqual([...keys].sort());
    const fieldsOf = (key: string) => Object.keys(ARABIC_POLICY_TEXTS[key]!.fields).sort();
    for (const key of helperKeys) expect(fieldsOf(key)).toEqual(fieldsOf(helperKeys[0]!));
    const arabicFields = Object.entries(ARABIC_POLICY_TEXTS)
      .filter(([key]) => !helperKeys.slice(1).includes(key))
      .flatMap(([, p]) => Object.keys(p.fields));
    expect(arabicFields.sort()).toEqual([...fields].sort());
  });

  it('falls back to the API text for a policy without Arabic, and shows English as is', () => {
    const unknown = {
      key: 'new.policy',
      title: 'New policy',
      description: 'From the API',
      appliesTo: 'Later',
      fields: [{ name: 'x', label: 'X' }],
    };
    expect(policyTexts('ar', unknown).title).toBe('New policy');
    const radii = {
      ...unknown,
      key: 'dispatch.radii',
      fields: [{ name: 'stepsMeters', label: 'R' }],
    };
    expect(policyTexts('en', radii).title).toBe('New policy');
    expect(policyTexts('ar', radii).fields['stepsMeters']).toBe('النطاقات، من الأصغر');
  });
});
