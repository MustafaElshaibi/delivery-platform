import type { ReceiptView } from '../application/order-receipt.service.js';
import { receiptDocument } from './receipt-document.js';

const receipt: ReceiptView = {
  number: '#83809729',
  currency: 'YER',
  currencyExponent: 2,
  timeZone: 'Asia/Aden',
  orderedAt: new Date('2027-01-01T22:20:00Z'),
  orderedAtLocal: '2027-01-02 01:20',
  deliveredAt: new Date('2027-01-01T22:27:00Z'),
  deliveredAtLocal: '2027-01-02 01:27',
  deliveryWindow: null,
  seller: {
    storeName: 'Demo Kitchen',
    storeNameAr: 'المطبخ التجريبي',
    merchantName: 'Demo Company',
    merchantNameAr: null,
  },
  deliveredBy: 'WASSEL',
  items: [
    {
      productName: 'Kabsa',
      productNameAr: 'كبسة',
      variantName: 'Family',
      options: [
        { groupName: 'Spice', name: 'Mild', priceMinor: '0' },
        { groupName: 'Extras', name: 'Rice', priceMinor: '70000' },
      ],
      quantity: 1,
      unitPriceMinor: '900000',
      lineTotalMinor: '970000',
    },
  ],
  discount: null,
  totals: {
    itemsSubtotalMinor: '970000',
    discountMinor: '0',
    deliveryFeeMinor: '200000',
    serviceFeeMinor: '0',
    taxMinor: '0',
    cashRoundingMinor: '0',
    payableMinor: '1170000',
  },
  payment: { method: 'ONLINE', paidMinor: '1170000' },
  refunds: [],
  support: { phone: null, email: null },
};
const summary = (r: ReceiptView, language: 'ar' | 'en' = 'en') =>
  receiptDocument(r, language).tables[1]!.rows.map((row) => row.cells);

describe('a receipt as a document (T-ORDER-014)', () => {
  it('says what was bought, that it was paid online, and that it is no tax invoice', () => {
    const d = receiptDocument(receipt, 'en');
    expect(d.title).toBe('Receipt');
    expect(d.note).toBe('This is a receipt, not a tax invoice.');
    const facts = Object.fromEntries(d.facts.map((f) => [f.label, f.value]));
    expect(facts).toMatchObject({
      'Receipt number': '#83809729',
      Payment: 'Paid online',
      Ordered: '2027-01-02 01:20',
      'Sold by': 'Demo Kitchen',
      'Delivered by': 'Wassel',
    });
    expect(facts).not.toHaveProperty('Support');
    expect(d.tables[0]!.rows.map((row) => row.cells)).toEqual([
      ['Kabsa · Family', '1', '9000.00', '9700.00'],
      ['Spice: Mild', null, null, null],
      ['Extras: Rice', null, '700.00', null],
    ]);
  });

  it('leaves out amounts of zero and keeps the total and what was paid', () => {
    expect(summary(receipt)).toEqual([
      ['Items total', '9700.00'],
      ['Delivery fee', '2000.00'],
      ['Total', '11700.00'],
      ['Amount paid', '11700.00'],
    ]);
  });

  it('shows a discount, rounding, recorded cash and refunds, in Arabic names where it has them', () => {
    const rows = summary(
      {
        ...receipt,
        discount: { label: 'Lunch', labelAr: 'غداء', amountMinor: '10000' },
        totals: { ...receipt.totals, discountMinor: '10000', cashRoundingMinor: '-50' },
        payment: { method: 'CASH', paidMinor: '1159950' },
        refunds: [{ amountMinor: '5000', refundedAtLocal: '2027-01-02 09:00' }],
      },
      'ar',
    );
    expect(rows).toContainEqual(['الخصم: غداء', '-100.00']);
    expect(rows).toContainEqual(['تقريب النقد', '-0.50']);
    expect(rows).toContainEqual(['المبلغ الذي سجّله المندوب', '11599.50']);
    expect(rows).toContainEqual(['مبلغ مسترد 2027-01-02 09:00', '50.00']);
    const facts = receiptDocument(receipt, 'ar').facts.map((f) => f.value);
    expect(facts).toContain('المطبخ التجريبي');
    // No Arabic name was given: the name as it is.
    expect(facts).toContain('Demo Company');
  });
});
