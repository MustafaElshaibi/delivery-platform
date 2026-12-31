import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { Alert, BackLink, Badge, Button, Card, Loading } from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { intlLocale } from '../../i18n/locale';
import {
  payableDate,
  payoutWording,
  position,
  signedMoney,
  stillPayableFor,
} from '../../lib/settlements';
import { orderRef } from '../../lib/order-ref';
import { getSettlement } from '../../server/settlements.functions';

type LineRow = NonNullable<
  Extract<Awaited<ReturnType<typeof getSettlement>>, { ok: true }>['value']
>['lines'][number];

/** One final statement: amounts, lines and the payments sent. No staff names, masked destination only. */
export const Route = createFileRoute('/_authed/settlements/$merchantId/$statementId')({
  component: StatementPage,
});

function StatementPage() {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const { merchantId, statementId } = Route.useParams();
  const fetchOne = useServerFn(getSettlement);
  const query = useQuery({
    queryKey: ['settlement', merchantId, statementId],
    queryFn: () => fetchOne({ data: { merchantId, statementId } }),
  });
  // Lines beyond the first page, fetched on request.
  const [more, setMore] = useState<{ lines: LineRow[]; next: number | null } | null>(null);
  const [moreBusy, setMoreBusy] = useState(false);
  const [moreError, setMoreError] = useState('');
  const back = (
    <BackLink to="/settlements/$merchantId" params={{ merchantId }} label={t.settlements.back} />
  );
  if (query.isPending) return <Loading shape="table">{t.common.loading}</Loading>;
  if (!query.data?.ok) {
    return (
      <div className="space-y-4">
        {back}
        <Alert>{query.data ? describe(query.data.error) : t.settlements.loadFailed}</Alert>
      </div>
    );
  }
  const { statement: s, payouts, feeOwnershipChanges } = query.data.value;
  const lines = [...query.data.value.lines, ...(more?.lines ?? [])];
  const next = more ? more.next : (query.data.value.nextAfterLine ?? null);
  const loadMore = async () => {
    if (next === null) return;
    setMoreBusy(true);
    setMoreError('');
    const r = await fetchOne({ data: { merchantId, statementId, afterLine: next } });
    setMoreBusy(false);
    if (!r.ok) return setMoreError(describe(r.error));
    setMore({
      lines: [...(more?.lines ?? []), ...r.value.lines],
      next: r.value.nextAfterLine ?? null,
    });
  };
  const money = (minor: string) => (
    <bdi dir="ltr">{signedMoney(minor, s.exponent, s.currency)}</bdi>
  );
  const pos = position(s.netMinor);
  const still = stillPayableFor(s.status, s.payableMinor, s.paidMinor);
  const when = (iso: string) => new Date(iso).toLocaleString(locale === 'ar' ? 'ar' : 'en-GB');
  return (
    <div className="space-y-6">
      {back}
      <Card>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="ws-title-lg">{t.settlements.title}</h1>
          <Badge tone={s.status === 'PAID' ? 'green' : 'slate'}>
            {t.settlements.statusNames[s.status] ?? s.status}
          </Badge>
        </div>
        <p className="ws-title-lg mt-4 text-primary" data-testid="statement-position">
          {t.settlements[pos.kind]}
          {pos.kind !== 'even' && <>: {money(pos.absolute)}</>}
        </p>
        <dl className="ws-num mt-5 grid grid-cols-2 gap-4 rounded-control bg-surface-sunken p-4 sm:grid-cols-4 [&_dd]:font-semibold">
          <div>
            <dt className="ws-caption text-text-muted">{t.settlements.broughtForward}</dt>
            <dd>{money(s.broughtForwardMinor)}</dd>
          </div>
          <div>
            <dt className="ws-caption text-text-muted">{t.settlements.periodNet}</dt>
            <dd>{money(s.periodNetMinor)}</dd>
          </div>
          <div>
            <dt className="ws-caption text-text-muted">{t.settlements.paid}</dt>
            <dd data-testid="statement-paid">{money(s.paidMinor)}</dd>
          </div>
          <div>
            <dt className="ws-caption text-text-muted">{t.settlements.stillPayable}</dt>
            <dd data-testid="statement-still">
              {still === null ? t.settlements.carriedNote : money(still)}
            </dd>
          </div>
        </dl>
        {s.payableFrom && still !== null && still !== '0' && (
          <p className="mt-4 ws-body-sm text-text-muted" data-testid="payable-from">
            {t.settlements.payableFrom(payableDate(s.payableFrom, intlLocale(locale)))}
          </p>
        )}
      </Card>
      {feeOwnershipChanges.length > 0 && (
        <Card title={t.settlements.feeMoved}>
          <p className="mb-3 ws-body-sm text-text-muted">{t.settlements.feeMovedIntro}</p>
          <ul className="space-y-2 ws-body-sm" data-testid="fee-changes">
            {feeOwnershipChanges.map((c) => (
              <li key={c.orderId} className="flex flex-wrap items-center gap-3">
                <span>
                  {t.settlements.order}: <bdi dir="ltr">{orderRef(c.orderNumber)}</bdi>
                </span>
                <span className="font-medium">
                  <bdi dir="ltr">{signedMoney(c.deliveryFeeMinor, s.exponent, c.currency)}</bdi>
                </span>
                <span>{t.settlements.feeReason[c.reason] ?? c.reason}</span>
                <span className="ws-caption text-text-muted">
                  <bdi>{when(c.changedAt)}</bdi>
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Card title={t.settlements.payouts}>
        {payouts.length === 0 ? (
          <p className="ws-body-sm text-text-muted">{t.settlements.noPayouts}</p>
        ) : (
          <ul className="space-y-3 ws-body-sm" data-testid="statement-payouts">
            {payouts.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-3">
                <Badge tone={p.status === 'SUCCEEDED' ? 'green' : 'slate'}>
                  {t.settlements.payoutWording[payoutWording(p.status)]}
                </Badge>
                <span>{money(p.amountMinor)}</span>
                <span className="text-text-muted">
                  {t.settlements.methodNames[p.method] ?? p.method}
                </span>
                <span>
                  {t.settlements.destination}: <bdi dir="ltr">{p.maskedDestination}</bdi>
                </span>
                {p.sentAt && (
                  <span className="ws-caption text-text-muted">
                    {t.settlements.sentAt}: <bdi>{when(p.sentAt)}</bdi>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title={t.settlements.lines}>
        <div className="-mx-4 overflow-x-auto sm:mx-0">
          <table className="ws-table" data-testid="statement-lines">
            <thead className="text-text-muted">
              <tr>
                <th>{t.settlements.time}</th>
                <th>{t.settlements.lineKind}</th>
                <th className="ws-end whitespace-nowrap">{t.settlements.amount}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {lines.map((l) => (
                <tr key={l.lineNo}>
                  <td>
                    <bdi>{l.occurredAt ? when(l.occurredAt) : '—'}</bdi>
                  </td>
                  <td>
                    {l.lineType === 'BROUGHT_FORWARD' ? t.settlements.broughtForward : l.kind}
                    {l.orderNumber && (
                      <span className="ms-2 ws-caption text-text-muted">
                        {t.settlements.order}: <bdi dir="ltr">{orderRef(l.orderNumber)}</bdi>
                      </span>
                    )}
                  </td>
                  <td className="ws-end whitespace-nowrap">{money(l.effectMinor)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 ws-caption text-text-muted" data-testid="lines-count">
          {t.settlements.showing(lines.length, s.lineCount)}
        </p>
        {moreError && <Alert>{moreError}</Alert>}
        {next !== null && (
          <Button variant="ghost" data-testid="lines-more" disabled={moreBusy} onClick={loadMore}>
            {t.settlements.moreLines}
          </Button>
        )}
      </Card>
    </div>
  );
}
