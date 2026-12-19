import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { Card, IdRef, ListState, Money, StatusBadge, useFinList } from '../../components/finance';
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
      <p className="max-w-3xl text-sm text-slate-600">{t.finance.cases.intro}</p>
      <Card title={t.finance.cases.title}>
        <p className="mb-3 text-xs text-slate-500">{t.finance.cases.readOnly}</p>
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-testid="cases-table">
            <thead className="text-slate-500">
              <tr>
                <th className="py-2 text-start font-medium">{t.finance.cases.payout}</th>
                <th className="py-2 text-start font-medium">{t.finance.common.status}</th>
                <th className="py-2 text-start font-medium">{t.finance.cases.kind}</th>
                <th className="py-2 text-end font-medium">{t.finance.cases.checks}</th>
                <th className="py-2 text-start font-medium">{t.finance.cases.nextCheck}</th>
                <th className="py-2 text-end font-medium">{t.finance.payouts.amount}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((p) => {
                const c = p.cases[0];
                return (
                  <tr key={p.id} data-testid={`case-${p.id}`}>
                    <td className="py-2">
                      <Link
                        to="/finance/payouts/$payoutId"
                        params={{ payoutId: p.id }}
                        className="underline"
                      >
                        <IdRef id={p.id} />
                      </Link>
                    </td>
                    <td className="py-2">
                      <StatusBadge
                        status={p.status}
                        label={t.finance.payoutStatus[p.status] ?? p.status}
                      />
                    </td>
                    <td className="py-2">
                      {c ? (t.finance.caseKind[c.kind] ?? c.kind) : '—'}
                      {c?.escalatedAt && (
                        <span className="ms-2 rounded bg-red-50 px-2 py-0.5 text-xs text-red-700">
                          {t.finance.cases.escalated}
                        </span>
                      )}
                    </td>
                    <td className="py-2 text-end">{c?.checks ?? 0}</td>
                    <td className="py-2">
                      {c?.nextCheckAt ? (
                        <bdi dir="ltr">{new Date(c.nextCheckAt).toLocaleString()}</bdi>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="py-2 text-end">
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
