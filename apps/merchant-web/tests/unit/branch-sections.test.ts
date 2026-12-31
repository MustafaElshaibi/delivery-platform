import { describe, expect, it } from 'vitest';
import { en } from '../../src/i18n/messages.en';
import type { MembershipView } from '../../src/lib/branch';
import { branchSections, merchantSections, placeOf } from '../../src/lib/branch-sections';

const merchant = (id: string, stores: string[]) =>
  ({ merchantId: id, stores: stores.map((s) => ({ id: s })) }) as unknown as MembershipView;

describe('the pages of a branch (T-MERCHANT-012)', () => {
  const labels = (can: string[], inventoryMode: 'TRACKED' | 'NOT_TRACKED' = 'NOT_TRACKED') =>
    branchSections(en, { inventoryMode } as never, (c) => can.includes(c)).map((s) => s.label);

  it('shows what the member may open, and stock only where it is counted', () => {
    expect(labels([])).toEqual(['Branch & hours', 'Menu & products']);
    expect(labels(['orders.handle', 'sales.view'], 'TRACKED')).toEqual([
      'Orders',
      'Branch & hours',
      'Sales',
      'Item claims',
      'Menu & products',
      'Stock',
    ]);
  });

  it('shows the documents of a merchant to its owner only', () => {
    const role = (r: string) => ({ role: r, capabilities: ['members.manage'] }) as never;
    expect(merchantSections(en, role('OWNER')).map((s) => s.label)).toEqual(['Team', 'Documents']);
    expect(merchantSections(en, role('MANAGER')).map((s) => s.label)).toEqual(['Team']);
  });
});

describe('what the sidebar is about', () => {
  const all = [merchant('m1', ['a', 'b']), merchant('m2', ['c']), merchant('m3', [])];
  const at = (open: { storeId?: string; merchantId?: string }, last: string | null = null) => {
    const place = placeOf(all, open, last);
    return place && [place.membership.merchantId, place.store?.id ?? null];
  };

  it('follows the open page, then the branch seen last, then the first one', () => {
    expect(at({ storeId: 'c' }, 'a')).toEqual(['m2', 'c']);
    expect(at({}, 'b')).toEqual(['m1', 'b']);
    expect(at({})).toEqual(['m1', 'a']);
    expect(at({}, 'gone')).toEqual(['m1', 'a']);
  });

  it('keeps the branch on a page of its own merchant only', () => {
    expect(at({ merchantId: 'm1' }, 'b')).toEqual(['m1', 'b']);
    expect(at({ merchantId: 'm2' }, 'b')).toEqual(['m2', 'c']);
    expect(at({ merchantId: 'm3' }, 'b')).toEqual(['m3', null]);
  });

  it('shows no other branch for one that is not the member’s', () => {
    expect(at({ storeId: 'x' }, 'a')).toBeNull();
    expect(at({ merchantId: 'x' }, 'a')).toBeNull();
    expect(placeOf([], {}, null)).toBeNull();
  });
});
