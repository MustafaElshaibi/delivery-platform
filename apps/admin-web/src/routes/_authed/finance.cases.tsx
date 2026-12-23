import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { Card, IdRef, ListState, Money, StatusBadge, useFinList } from '../../components/finance';
import { useFormatTime } from '../../components/support';
import { useT } from '../../i18n/i18n';
import { hasPermission } from '../../lib/permissions';
import { finPayouts, type Payout } from '../../server/finance.functions';

export const Route = createFileRoute('/_authed/finance/cases')({
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'settlements.read')) throw redirect({ to: '/' });
  },
  component: CasesPage,
});

/** Payouts whose outcome is not settled: UNKNOWN, still PROCESSING, or with a case of their own. */
function CasesPage() {
  const formatTime = useFormatTime();
  const t = useT();
  const fetchFn = useServerFn(finPayouts);
  const unknown = useFinList(['cases', 'UNKNOWN'], (cursor) =>
    fetchFn({ data: { status: 'UNKNOWN', ...(cursor ? { cursor } : {}) } }),
  );
  const processing = useFinList(['cases', 'PROCESSING'], (cursor) =>
    fetchFn({ data: { status: 'PROCESSING', ...(cursor ? { cursor } : {}) } }),
  );
  const rows: Payout[] = [...unknown.items, ...processing.items].sort(
    (a, b) =>
      Number(Boolean(b.cases.some((c) => c.escalatedAt))) -
      Number(Boolean(a.cases.some((c) => c.escalatedAt))),
  );
  const state =
    unknown.loading || processing.loading ? unknown : unknown.error ? unknown : processing;
  return (
    <div className="space-y-5">
      <p className="max-w-3xl ws-body-sm text-text-muted">{t.finance.cases.intro}</p>
      <Card title={t.finance.cases.title}>
        <p className="mb-3 ws-caption text-text-muted">{t.finance.cases.readOnly}</p>
        <div className="overflow-x-auto">
          <table className="ws-table" data-testid="cases-table">
            <thead>
              <tr>
                <th>{t.finance.cases.payout}</th>
                <th>{t.finance.common.status}</th>
                <th>{t.finance.cases.kind}</th>
                <th className="ws-end">{t.finance.cases.checks}</th>
                <th>{t.finance.cases.nextCheck}</th>
                <th className="ws-end">{t.finance.payouts.amount}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => {
                const c = p.cases[0];
                return (
                  <tr key={p.id} data-testid={`case-${p.id}`}>
                    <td>
                      <Link
                        to="/finance/payouts/$payoutId"
                        params={{ payoutId: p.id }}
                        className="link"
                      >
                        <IdRef id={p.id} />
                      </Link>
                    </td>
                    <td>
                      <StatusBadge
                        status={p.status}
                        label={t.finance.payoutStatus[p.status] ?? p.status}
                      />
                    </td>
                    <td>
                      {c ? (t.finance.caseKind[c.kind] ?? c.kind) : '—'}
                      {c?.escalatedAt && (
                        <span className="ms-2 ws-badge ws-badge--danger">
                          {t.finance.cases.escalated}
                        </span>
                      )}
                    </td>
                    <td className="ws-end whitespace-nowrap">{c?.checks ?? 0}</td>
                    <td>{c?.nextCheckAt ? <bdi>{formatTime(c.nextCheckAt)}</bdi> : '—'}</td>
                    <td className="ws-end whitespace-nowrap">
                      <Money minor={p.amountMinor} currency={p.currency} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {rows.length === 0 ? <ListState list={state} empty={t.finance.cases.empty} /> : null}
      </Card>
    </div>
  );
}
