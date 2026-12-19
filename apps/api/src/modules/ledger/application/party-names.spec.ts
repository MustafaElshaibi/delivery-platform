import { PartyNames } from './party-names.js';

/** One batched lookup per party type, nulls for the unknown, and the right type for a shared id. */
describe('PartyNames', () => {
  const calls = { merchants: [] as string[][], accounts: [] as string[][] };
  const names = new PartyNames(
    {
      merchantNames: (ids: readonly string[]) => {
        calls.merchants.push([...ids]);
        return Promise.resolve(new Map(ids.filter((i) => i === 'm1').map((i) => [i, 'Shop One'])));
      },
    } as never,
    {
      displayNames: (ids: string[]) => {
        calls.accounts.push(ids);
        return Promise.resolve(new Map(ids.filter((i) => i === 'c1').map((i) => [i, 'Cara'])));
      },
    } as never,
  );

  beforeEach(() => {
    calls.merchants.length = 0;
    calls.accounts.length = 0;
  });

  it('looks each type up once for a whole page, without duplicates', async () => {
    const found = await names.lookup([
      { partyType: 'MERCHANT', partyId: 'm1' },
      { partyType: 'MERCHANT', partyId: 'm1' },
      { partyType: 'MERCHANT', partyId: 'm2' },
      { partyType: 'COURIER', partyId: 'c1' },
      { partyType: 'COURIER', partyId: 'c1' },
    ]);
    expect(calls.merchants).toEqual([['m1', 'm2']]);
    expect(calls.accounts).toEqual([['c1']]);
    expect(PartyNames.nameOf(found, { partyType: 'MERCHANT', partyId: 'm1' })).toBe('Shop One');
    expect(PartyNames.nameOf(found, { partyType: 'COURIER', partyId: 'c1' })).toBe('Cara');
  });

  it('gives null for an unknown party, a missing party and a wrong type', async () => {
    const found = await names.lookup([
      { partyType: 'MERCHANT', partyId: 'm2' },
      { partyType: null, partyId: null },
    ]);
    expect(PartyNames.nameOf(found, { partyType: 'MERCHANT', partyId: 'm2' })).toBeNull();
    expect(PartyNames.nameOf(found, { partyType: null, partyId: null })).toBeNull();
    expect(PartyNames.nameOf(found, { partyType: 'COURIER', partyId: 'm1' })).toBeNull();
  });

  it('asks nothing when a page has no parties', async () => {
    await names.lookup([]);
    expect(calls.merchants).toEqual([]);
    expect(calls.accounts).toEqual([]);
  });
});
