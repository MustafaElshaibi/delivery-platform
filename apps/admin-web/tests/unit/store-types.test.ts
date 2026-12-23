import { describe, expect, it } from 'vitest';
import { storeTypeName, typesOfferedIn } from '../../src/lib/store-types';

const type = (code: string, status: string, enabled: boolean) => ({
  code,
  status,
  markets: [{ marketId: 'm1', enabled }],
});

describe('store types', () => {
  it('offers only active types enabled in the market', () => {
    const types = [
      type('A', 'ACTIVE', true),
      type('B', 'ACTIVE', false),
      type('C', 'INACTIVE', true),
    ];
    expect(typesOfferedIn(types, 'm1').map((t) => t.code)).toEqual(['A']);
    expect(typesOfferedIn(types, 'm2')).toEqual([]);
  });

  it('shows the name in the reader’s language', () => {
    const t = { name: 'Flowers', nameAr: 'ورود' };
    expect(storeTypeName(t, 'ar')).toBe('ورود');
    expect(storeTypeName(t, 'en')).toBe('Flowers');
  });
});
