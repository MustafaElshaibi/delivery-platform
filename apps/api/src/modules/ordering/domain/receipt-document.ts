import { formatMinor } from '../../ledger/ledger.public.js';
import type {
  DocumentContent,
  DocumentFact,
  DocumentLanguage,
  DocumentRow,
} from '../../reporting/reporting.public.js';
import type { ReceiptView } from '../application/order-receipt.service.js';
import { RECEIPT_WORDS } from './receipt-words.js';

/** The receipt as a document: the same facts and amounts as the screens, nothing more. */
export function receiptDocument(r: ReceiptView, language: DocumentLanguage): DocumentContent {
  const t = RECEIPT_WORDS[language];
  const named = (name: string, nameAr: string | null) =>
    language === 'ar' ? (nameAr ?? name) : name;
  const money = (minor: string) => formatMinor(BigInt(minor), r.currencyExponent);
  const isZero = (minor: string) => BigInt(minor) === 0n;
  const fact = (label: string, value: string, kind: DocumentFact['kind'] = 'text') => ({
    label,
    value,
    kind,
  });
  const line = (...cells: (string | null)[]): DocumentRow => ({ role: 'line', cells });
  const cash = r.payment.method === 'CASH';
  const window = r.deliveryWindow;
  const support = [r.support?.phone, r.support?.email].filter(Boolean).join(' · ');
  const { totals } = r;

  return {
    language,
    title: t.title,
    note: t.notTaxInvoice,
    facts: [
      fact(t.number, r.number, 'code'),
      fact(t.payment, cash ? t.cash : t.online),
      // Already in the store's own time zone: shown as they are, not as UTC instants.
      fact(t.ordered, r.orderedAtLocal, 'code'),
      fact(t.delivered, r.deliveredAtLocal, 'code'),
      ...(window
        ? [
            fact(
              t.chosenTime,
              `${window.localDate} ${window.localStart} - ${window.localEnd}`,
              'code',
            ),
          ]
        : []),
      fact(t.soldBy, named(r.seller.storeName, r.seller.storeNameAr)),
      fact(t.merchant, named(r.seller.merchantName, r.seller.merchantNameAr)),
      fact(t.deliveredBy, r.deliveredBy === 'STORE' ? t.storeCourier : t.wassel),
      ...(support ? [fact(t.support, support, 'code')] : []),
    ],
    warnings: [],
    tables: [
      {
        title: null,
        columns: [
          { key: 'item', label: t.item, kind: 'text' },
          { key: 'quantity', label: t.quantity, kind: 'count' },
          { key: 'each', label: t.each, kind: 'money' },
          { key: 'amount', label: `${t.amount} (${r.currency})`, kind: 'money' },
        ],
        rows: r.items.flatMap((i) => [
          line(
            [named(i.productName, i.productNameAr), i.variantName].filter(Boolean).join(' · '),
            i.quantity.toString(),
            money(i.unitPriceMinor),
            money(i.lineTotalMinor),
          ),
          ...i.options.map((o): DocumentRow => ({
            role: 'detail',
            cells: [
              `${o.groupName}: ${o.name}`,
              null,
              isZero(o.priceMinor) ? null : money(o.priceMinor),
              null,
            ],
          })),
        ]),
        empty: '',
      },
      {
        title: null,
        columns: [
          { key: 'summary', label: t.summary, kind: 'text' },
          { key: 'amount', label: `${t.amount} (${r.currency})`, kind: 'money' },
        ],
        rows: [
          line(t.subtotal, money(totals.itemsSubtotalMinor)),
          ...(isZero(totals.discountMinor)
            ? []
            : [
                line(
                  r.discount
                    ? `${t.discount}: ${named(r.discount.label, r.discount.labelAr)}`
                    : t.discount,
                  money(`-${totals.discountMinor}`),
                ),
              ]),
          line(t.deliveryFee, money(totals.deliveryFeeMinor)),
          ...[
            [t.serviceFee, totals.serviceFeeMinor] as const,
            [t.tax, totals.taxMinor] as const,
            [t.rounding, totals.cashRoundingMinor] as const,
          ].flatMap(([label, minor]) => (isZero(minor) ? [] : [line(label, money(minor))])),
          { role: 'total', cells: [t.total, money(totals.payableMinor)] },
          ...(r.payment.paidMinor === null
            ? []
            : [line(cash ? t.cashRecorded : t.onlinePaid, money(r.payment.paidMinor))]),
          ...r.refunds.map((refund) =>
            line(`${t.refunded} ${refund.refundedAtLocal}`, money(refund.amountMinor)),
          ),
        ],
        empty: '',
      },
    ],
  };
}
