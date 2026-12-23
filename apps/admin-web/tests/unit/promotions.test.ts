import { describe, expect, it } from 'vitest';
import {
  canRaise,
  codeBody,
  emptyCodeForm,
  percentText,
  type CodeForm,
} from '../../src/lib/promotions';

const market = { marketId: 'm', exponent: 2, timeZone: 'Asia/Aden' };
const now = new Date('2026-12-01T00:00:00Z');
const form: CodeForm = {
  ...emptyCodeForm,
  code: ' welcome10 ',
  name: 'Welcome',
  percent: '10',
  startsAt: '2026-12-02T09:00',
  endsAt: '2026-12-09T09:00',
  budget: '1,000.50',
};

describe('promo code form (ADR-0048)', () => {
  it('upper-cases and trims the code and converts figures exactly', () => {
    expect(codeBody(form, market, now)).toEqual({
      ok: true,
      body: {
        marketId: 'm',
        code: 'WELCOME10',
        name: 'Welcome',
        discountType: 'PERCENTAGE',
        rateBps: 1000,
        firstOrderOnly: false,
        startsAt: '2026-12-02T06:00:00.000Z',
        endsAt: '2026-12-09T06:00:00.000Z',
        budgetMinor: '100050',
        perCustomerLimit: 1,
      },
    });
  });

  it('a code needs a budget and a limit per customer; each problem names its field', () => {
    const made = codeBody(
      { ...form, code: 'ab', budget: '', perCustomer: '', percent: '0', endsAt: '' },
      market,
      now,
    );
    expect(made).toEqual({
      ok: false,
      problems: {
        code: 'code',
        budgetMinor: 'required',
        perCustomerLimit: 'count',
        rateBps: 'percent',
        endsAt: 'required',
      },
    });
  });

  it('shows basis points as a percentage', () => {
    expect([percentText(1250), percentText(1000), percentText(5)]).toEqual(['12.5', '10', '0.05']);
  });
});

describe('raising a code budget', () => {
  it('is offered only below the amount that is never exceeded', () => {
    expect(canRaise('99999', '100000')).toBe(true);
    expect(canRaise('100000', '100000')).toBe(false);
    expect(canRaise('500000', '100000')).toBe(false);
    expect(canRaise('500000', undefined)).toBe(true);
  });
});
