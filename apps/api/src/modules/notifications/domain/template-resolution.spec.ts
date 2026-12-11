import { localeChain, orderSlots, type Slot } from './template-resolution.js';

const slot = (
  locale: string,
  scope: Slot['scope'],
  id: { country?: string; marketId?: string } = {},
): Slot => ({ locale, scope, country: id.country ?? null, marketId: id.marketId ?? null });

describe('localeChain', () => {
  it('requested, market default, ar, en, without duplicates', () => {
    expect(localeChain({ requestedLocale: 'en', marketDefaultLanguage: 'ar' })).toEqual([
      'en',
      'ar',
    ]);
    expect(localeChain({ marketDefaultLanguage: 'en' })).toEqual(['en', 'ar']);
    expect(localeChain({})).toEqual(['ar', 'en']);
  });
  it('ignores languages the platform has no templates for', () => {
    expect(localeChain({ requestedLocale: 'fr', marketDefaultLanguage: 'tr' })).toEqual([
      'ar',
      'en',
    ]);
    expect(localeChain({ requestedLocale: 'EN' })).toEqual(['en', 'ar']);
  });
});

describe('orderSlots', () => {
  const market = { marketId: 'm1' };
  const slots = [
    slot('ar', 'GLOBAL'),
    slot('en', 'GLOBAL'),
    slot('ar', 'COUNTRY', { country: 'YE' }),
    slot('ar', 'MARKET', market),
    slot('ar', 'MARKET', { marketId: 'other' }),
    slot('ar', 'COUNTRY', { country: 'SA' }),
  ];
  it('market, then country, then global inside a language', () => {
    const ordered = orderSlots(slots, { marketId: 'm1', country: 'YE', requestedLocale: 'ar' });
    expect(ordered.map((s) => `${s.locale}:${s.scope}`)).toEqual([
      'ar:MARKET',
      'ar:COUNTRY',
      'ar:GLOBAL',
      'en:GLOBAL',
    ]);
  });
  it('drops scopes that do not apply to the context', () => {
    const ordered = orderSlots(slots, { requestedLocale: 'ar' });
    expect(ordered.map((s) => s.scope)).toEqual(['GLOBAL', 'GLOBAL']);
  });
  it('prefers the requested language over a more specific scope in another language', () => {
    const ordered = orderSlots(slots, { marketId: 'm1', requestedLocale: 'en' });
    expect(ordered[0]).toMatchObject({ locale: 'en', scope: 'GLOBAL' });
    expect(ordered[1]).toMatchObject({ locale: 'ar', scope: 'MARKET' });
  });
  it('falls back to the market default language, then ar, then en', () => {
    const only = [slot('en', 'GLOBAL'), slot('ar', 'GLOBAL')];
    expect(orderSlots(only, { requestedLocale: 'en' }).map((s) => s.locale)).toEqual(['en', 'ar']);
    expect(orderSlots(only, { marketDefaultLanguage: 'en' }).map((s) => s.locale)).toEqual([
      'en',
      'ar',
    ]);
    expect(
      orderSlots([slot('en', 'GLOBAL')], { requestedLocale: 'ar' }).map((s) => s.locale),
    ).toEqual(['en']);
  });
});
