import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { type Receipt, ReceiptDocument } from '../../src/components/receipt-document';
import { signedMoney } from '../../src/lib/receipt';

const receipt: Receipt = {
  number: '#6789AB',
  currency: 'YER',
  currencyExponent: 2,
  timeZone: 'Asia/Aden',
  orderedAt: '2027-02-07T10:00:00.000Z',
  orderedAtLocal: '2027-02-07 13:00',
  deliveredAt: '2027-02-07T11:00:00.000Z',
  deliveredAtLocal: '2027-02-07 14:00',
  deliveryWindow: null,
  seller: {
    storeName: 'Crater Grill',
    storeNameAr: 'مشويات كريتر',
    merchantName: 'Grill Company',
    merchantNameAr: null,
  },
  deliveredBy: 'STORE',
  items: [
    {
      productName: 'Kofta',
      productNameAr: 'كفتة',
      variantName: null,
      options: [{ groupName: 'Extras', name: 'Cheese', priceMinor: '20000' }],
      quantity: 2,
      unitPriceMinor: '100000',
      lineTotalMinor: '240000',
    },
  ],
  discount: { label: 'Lunch offer', labelAr: null, amountMinor: '10000' },
  totals: {
    itemsSubtotalMinor: '240000',
    discountMinor: '10000',
    deliveryFeeMinor: '50050',
    serviceFeeMinor: '0',
    taxMinor: '0',
    cashRoundingMinor: '-50',
    payableMinor: '280000',
  },
  payment: { method: 'CASH', paidMinor: '270000' },
  refunds: [{ amountMinor: '5000', refundedAtLocal: '2027-02-08 09:00' }],
  support: null,
};

const page = (lang: 'ar' | 'en', value: Receipt = receipt) =>
  renderToStaticMarkup(createElement(ReceiptDocument, { receipt: value, lang }));

describe('receipt page (T-ORDER-014)', () => {
  it('signs the rounding line', () => {
    expect(signedMoney('-50', 'YER', 2)).toBe('-0.50 YER');
    expect(signedMoney('1500', 'XTS', 0)).toBe('1,500 XTS');
  });

  it('writes the whole receipt in English', () => {
    const html = page('en');
    for (const text of [
      'dir="ltr"',
      '#6789AB',
      'Sold by',
      'Crater Grill',
      'Grill Company',
      'The store&#x27;s own courier',
      '\u20661,000.00 YER\u2069 each',
      'Cheese',
      'Discount: Lunch offer',
      '-100.00 YER',
      '-0.50 YER',
      '2,800.00 YER',
      'Cash recorded by the courier',
      '2,700.00 YER',
      'Refunds made',
      'This is a receipt, not a tax invoice.',
    ]) {
      expect(html).toContain(text);
    }
    // Zero service fee and tax have no line.
    expect(html).not.toContain('Service fee');
    expect(html).not.toContain('>Tax<');
  });

  it('writes it in Arabic, right to left, with the Arabic names where there are some', () => {
    const html = page('ar', { ...receipt, deliveredBy: 'WASSEL' });
    for (const text of [
      'dir="rtl"',
      'مشويات كريتر',
      'Grill Company',
      'كفتة',
      'وصّل',
      'هذا إيصال وليس فاتورة ضريبية.',
    ]) {
      expect(html).toContain(text);
    }
    expect(html).not.toContain('Crater Grill');
  });
});
