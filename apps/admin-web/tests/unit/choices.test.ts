import { describe, expect, it } from 'vitest';
import {
  askForOrders,
  askForPeople,
  matches,
  type Option,
  shown,
  step,
  toOption,
} from '../../src/lib/choices';

const mandi: Option = { id: '1', name: 'مندي الحضرمي', detail: 'عدن (YER)' };
const grill: Option = { id: '2', name: 'Crater Grill', detail: 'Aden (YER)' };

describe('lists to choose from (T-WEB-019)', () => {
  it('shows every line until something is typed', () => {
    expect(shown([mandi, grill], [], '')).toEqual([mandi, grill]);
    expect(shown([mandi, grill], [], '  ')).toEqual([mandi, grill]);
  });

  it('matches every word typed, in the name or the detail, however it is spelled', () => {
    expect(matches(grill, 'aden gri')).toBe(true);
    expect(matches(grill, 'mukalla grill')).toBe(false);
    expect(matches({ id: '3', name: 'مطعم أحمد' }, 'احمد')).toBe(true);
  });

  it('adds what the server found after the lines already there, once each', () => {
    const more: Option = { id: '9', name: 'Grill 9' };
    expect(shown([mandi, grill], [grill, more], 'grill')).toEqual([grill, more]);
  });

  it('asks the server only for texts it understands', () => {
    expect(askForPeople('a')).toBe(false);
    expect(askForPeople('سل')).toBe(true);
    expect(askForPeople('123')).toBe(false);
    expect(askForPeople('٧٧١٢')).toBe(true);
    expect(askForOrders('#963802')).toBe(false);
    expect(askForOrders('#96380200')).toBe(true);
    expect(askForOrders('Crater Grill')).toBe(false);
  });

  it('moves within the list and never outside it', () => {
    expect(step(-1, 1, 3)).toBe(0);
    expect(step(2, 1, 3)).toBe(2);
    expect(step(0, -1, 3)).toBe(0);
    expect(step(0, 1, 0)).toBe(-1);
  });

  it('names a row in the language of the page, and a nameless one in words', () => {
    const row = {
      id: '1',
      name: 'Aden Sweets',
      nameAr: 'حلويات عدن',
      detail: 'Aden',
      detailAr: null,
      status: 'SUSPENDED',
      at: null,
    };
    const words = { ar: true, unnamed: 'بلا اسم', status: () => 'موقوف' };
    expect(toOption(row, words)).toEqual({ id: '1', name: 'حلويات عدن', detail: 'Aden · موقوف' });
    expect(toOption({ ...row, name: '', nameAr: null }, words).name).toBe('بلا اسم');
  });
});
