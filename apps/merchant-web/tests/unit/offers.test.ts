import { describe, expect, it } from 'vitest';
import { emptyOfferForm, limitIn, offerBody, type OfferForm } from '../../src/lib/offers';

const context = { exponent: 2, timeZone: 'Asia/Aden', now: new Date('2026-12-01T00:00:00Z') };
const form: OfferForm = {
  ...emptyOfferForm,
  name: ' Lunch ',
  percent: '12.5',
  startsAt: '2026-12-02T09:00',
  endsAt: '2026-12-09T09:00',
};

describe('offer form (ADR-0048)', () => {
  it('converts percentages, amounts and branch wall time exactly', () => {
    const made = offerBody(
      { ...form, maxDiscount: '1,500.05', budget: '٢٠٠٠٠', perCustomer: '2' },
      context,
    );
    expect(made).toEqual({
      ok: true,
      body: {
        name: 'Lunch',
        discountType: 'PERCENTAGE',
        rateBps: 1250,
        maxDiscountMinor: '150005',
        firstOrderOnly: false,
        startsAt: '2026-12-02T06:00:00.000Z',
        endsAt: '2026-12-09T06:00:00.000Z',
        budgetMinor: '2000000',
        perCustomerLimit: 2,
      },
    });
  });

  it('sends only the fields of the chosen kind and scope', () => {
    const made = offerBody(
      { ...form, discountType: 'FIXED', amount: '3', wholeStore: false, productIds: ['p'] },
      context,
    );
    expect(made.ok && made.body).toMatchObject({ amountMinor: '300', productIds: ['p'] });
    expect(made.ok && made.body).not.toHaveProperty('rateBps');
  });

  it('names the field of each problem and sends nothing', () => {
    const made = offerBody(
      {
        ...form,
        name: ' ',
        percent: '101',
        budget: '0',
        endsAt: '2026-11-01T09:00',
        wholeStore: false,
        perCustomer: '1001',
      },
      context,
    );
    expect(made).toEqual({
      ok: false,
      problems: {
        name: 'required',
        rateBps: 'percent',
        budgetMinor: 'amount',
        endsAt: 'end',
        productIds: 'products',
        perCustomerLimit: 'count',
      },
    });
  });

  it('reads the limit a refusal names', () => {
    expect(limitIn('at most 5000')).toBe('5000');
    expect(limitIn('required')).toBeNull();
  });
});
