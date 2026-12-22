import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { Alert, Badge, Button, Card } from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { payoutWording, position, signedMoney, stillPayableFor } from '../../lib/settlements';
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
    <Link to="/settlements/$merchantId" params={{ merchantId }} className="text-sm underline">
      {t.settlements.back}
    </Link>
  );
  if (query.isPending) return <p className="text-sm text-slate-500">{t.common.loading}</p>;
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
          <h1 className="text-xl font-semibold">{t.settlements.title}</h1>
          <Badge tone={s.status === 'PAID' ? 'green' : 'slate'}>
            {t.settlements.statusNames[s.status] ?? s.status}
          </Badge>
        </div>
        <p className="mt-3 text-lg" data-testid="statement-position">
          {t.settlements[pos.kind]}
          {pos.kind !== 'even' && <>: {money(pos.absolute)}</>}
        </p>
        <dl className="mt-4 grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
          <div>
            <dt className="text-xs text-slate-500">{t.settlements.broughtForward}</dt>
            <dd>{money(s.broughtForwardMinor)}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">{t.settlements.periodNet}</dt>
            <dd>{money(s.periodNetMinor)}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">{t.settlements.paid}</dt>
            <dd data-testid="statement-paid">{money(s.paidMinor)}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">{t.settlements.stillPayable}</dt>
            <dd data-testid="statement-still">
              {still === null ? t.settlements.carriedNote : money(still)}
            </dd>
          </div>
        </dl>
      </Card>
      {feeOwnershipChanges.length > 0 && (
        <Card title={t.settlements.feeMoved}>
          <p className="mb-3 text-sm text-slate-500">{t.settlements.feeMovedIntro}</p>
          <ul className="space-y-2 text-sm" data-testid="fee-changes">
            {feeOwnershipChanges.map((c) => (
              <li key={c.orderId} className="flex flex-wrap items-center gap-3">
                <span>
                  {t.settlements.order}: <bdi dir="ltr">{c.orderId.slice(0, 8)}</bdi>
                </span>
                <span className="font-medium">
                  <bdi dir="ltr">{signedMoney(c.deliveryFeeMinor, s.exponent, c.currency)}</bdi>
                </span>
                <span>{t.settlements.feeReason[c.reason] ?? c.reason}</span>
                <span className="text-xs text-slate-500">
                  <bdi dir="ltr">{when(c.changedAt)}</bdi>
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Card title={t.settlements.payouts}>
        {payouts.length === 0 ? (
          <p className="text-sm text-slate-500">{t.settlements.noPayouts}</p>
        ) : (
          <ul className="space-y-3 text-sm" data-testid="statement-payouts">
            {payouts.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-3">
                <Badge tone={p.status === 'SUCCEEDED' ? 'green' : 'slate'}>
                  {t.settlements.payoutWording[payoutWording(p.status)]}
                </Badge>
                <span>{money(p.amountMinor)}</span>
                <span className="text-slate-500">
                  {t.settlements.methodNames[p.method] ?? p.method}
                </span>
                <span>
                  {t.settlements.destination}: <bdi dir="ltr">{p.maskedDestination}</bdi>
                </span>
                {p.sentAt && (
                  <span className="text-xs text-slate-500">
                    {t.settlements.sentAt}: <bdi dir="ltr">{when(p.sentAt)}</bdi>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title={t.settlements.lines}>
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-testid="statement-lines">
            <thead className="text-slate-500">
              <tr>
                <th className="py-2 text-start font-medium">{t.settlements.time}</th>
                <th className="py-2 text-start font-medium">{t.settlements.lineKind}</th>
                <th className="py-2 text-end font-medium">{t.settlements.amount}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {lines.map((l) => (
                <tr key={l.lineNo}>
                  <td className="py-2">
                    <bdi dir="ltr">{l.occurredAt ? when(l.occurredAt) : '—'}</bdi>
                  </td>
                  <td className="py-2">
                    {l.lineType === 'BROUGHT_FORWARD' ? t.settlements.broughtForward : l.kind}
                    {l.orderId && (
                      <span className="ms-2 text-xs text-slate-500">
                        {t.settlements.order}: <bdi dir="ltr">{l.orderId.slice(0, 8)}</bdi>
                      </span>
                    )}
                  </td>
                  <td className="py-2 text-end">{money(l.effectMinor)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-xs text-slate-500" data-testid="lines-count">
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
