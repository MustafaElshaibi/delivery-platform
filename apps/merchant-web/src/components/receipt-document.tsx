import type { components } from '@dp/api-client';
import type { ReactNode } from 'react';
import { messagesFor } from '../i18n/i18n';
import type { Locale } from '../i18n/locale';
import { isZero, signedMoney } from '../lib/receipt';

export type Receipt = components['schemas']['ReceiptDto'];

function Row({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-wrap justify-between gap-x-4 py-0.5">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/**
 * The customer's receipt as a page that prints (T-ORDER-014), in the language asked for whatever
 * the portal's own language is. It shows only what the API's receipt holds.
 */
export function ReceiptDocument({ receipt, lang }: { receipt: Receipt; lang: Locale }) {
  const t = messagesFor(lang).receipt;
  const named = (name: string, nameAr: string | null) => (lang === 'ar' ? (nameAr ?? name) : name);
  const money = (minor: string) => (
    <bdi dir="ltr">{signedMoney(minor, receipt.currency, receipt.currencyExponent)}</bdi>
  );
  const at = (local: string) => <bdi dir="ltr">{local}</bdi>;
  const { totals, seller, support } = receipt;
  const extras = [
    [t.deliveryFee, totals.deliveryFeeMinor, true],
    [t.serviceFee, totals.serviceFeeMinor, false],
    [t.tax, totals.taxMinor, false],
    [t.rounding, totals.cashRoundingMinor, false],
  ] as const;
  return (
    <article
      lang={lang}
      dir={lang === 'ar' ? 'rtl' : 'ltr'}
      className="receipt ws-body-sm mx-auto max-w-xl space-y-4"
      data-testid="receipt"
    >
      <header>
        <h1 className="ws-title-lg">{t.title}</h1>
        <dl>
          <Row label={t.number}>{at(receipt.number)}</Row>
          <Row label={t.ordered}>{at(receipt.orderedAtLocal)}</Row>
          <Row label={t.delivered}>{at(receipt.deliveredAtLocal)}</Row>
          <Row label={t.soldBy}>
            <bdi>{named(seller.storeName, seller.storeNameAr)}</bdi>
          </Row>
          <Row label={t.merchant}>
            <bdi>{named(seller.merchantName, seller.merchantNameAr)}</bdi>
          </Row>
          <Row label={t.deliveredBy}>{t.providers[receipt.deliveredBy] ?? receipt.deliveredBy}</Row>
        </dl>
      </header>
      <section>
        <h2 className="ws-title-sm">{t.items}</h2>
        <ul className="divide-y divide-border">
          {receipt.items.map((item, i) => (
            <li key={i} className="py-2">
              <div className="flex justify-between gap-4">
                <span>
                  {item.quantity} ×{' '}
                  <bdi>{named(item.productName, item.productNameAr)}</bdi>
                  {item.variantName && (
                    <>
                      {' · '}
                      <bdi>{item.variantName}</bdi>
                    </>
                  )}
                </span>
                {money(item.lineTotalMinor)}
              </div>
              <div className="ws-muted">
                {/* Isolated, or right-to-left text puts the currency before the amount. */}
                {t.each(
                  `\u2066${signedMoney(item.unitPriceMinor, receipt.currency, receipt.currencyExponent)}\u2069`,
                )}
                {item.options.map((o, j) => (
                  <div key={j}>
                    <bdi>{o.groupName}</bdi>: <bdi>{o.name}</bdi>
                    {!isZero(o.priceMinor) && <> (+{money(o.priceMinor)})</>}
                  </div>
                ))}
              </div>
            </li>
          ))}
        </ul>
      </section>
      <dl className="border-t border-border pt-3">
        <Row label={t.subtotal}>{money(totals.itemsSubtotalMinor)}</Row>
        {!isZero(totals.discountMinor) && (
          <Row
            label={
              receipt.discount ? (
                <bdi>
                  {t.discount(named(receipt.discount.label, receipt.discount.labelAr ?? null))}
                </bdi>
              ) : (
                t.discountPlain
              )
            }
          >
            {money(`-${totals.discountMinor}`)}
          </Row>
        )}
        {extras.map(
          ([label, minor, always]) =>
            (always || !isZero(minor)) && (
              <Row key={label} label={label}>
                {money(minor)}
              </Row>
            ),
        )}
        <div className="ws-title-sm">
          <Row label={t.total}>{money(totals.payableMinor)}</Row>
        </div>
      </dl>
      <dl className="border-t border-border pt-3">
        <Row label={t.payment}>{receipt.payment.method === 'CASH' ? t.cash : t.online}</Row>
        {receipt.payment.paidMinor !== null && (
          <Row label={receipt.payment.method === 'CASH' ? t.cashRecorded : t.onlinePaid}>
            {money(receipt.payment.paidMinor)}
          </Row>
        )}
        {receipt.refunds.map((r, i) => (
          <Row
            key={i}
            label={
              <>
                {t.refunds} {at(r.refundedAtLocal)}
              </>
            }
          >
            {money(r.amountMinor)}
          </Row>
        ))}
      </dl>
      <footer className="space-y-1 border-t border-border pt-3">
        {support && (
          <p>
            {t.support}:{' '}
            {[support.phone, support.email].filter(Boolean).map((v, i) => (
              <span key={i}>
                {i > 0 && ' · '}
                <bdi dir="ltr">{v}</bdi>
              </span>
            ))}
          </p>
        )}
        <p className="font-semibold">{t.notTaxInvoice}</p>
      </footer>
    </article>
  );
}
