import { createFileRoute, Link, redirect, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { MarketSelect, ReportState, StatusBadge, useFinReport } from '../../components/finance';
import { OrderRef, When } from '../../components/refunds';
import { Card } from '../../components/ui';
import { useT } from '../../i18n/i18n';
import { hasPermission } from '../../lib/permissions';
import { CASE_KINDS, CASE_STATUSES, LIST_LIMIT } from '../../lib/refunds';
import { rfCases } from '../../server/refunds.functions';

/** The reconciliation queue (T-WEB-016, ADR-0036 §7.3). */
export const Route = createFileRoute('/_authed/finance/payment-cases/')({
  validateSearch: z.object({
    marketId: z.uuid().optional(),
    status: z.enum(CASE_STATUSES).optional(),
    kind: z.enum(CASE_KINDS).optional(),
  }),
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'payments.read')) throw redirect({ to: '/' });
  },
  component: PaymentCasesPage,
});

function PaymentCasesPage() {
  const t = useT();
  const { marketId, status, kind } = Route.useSearch();
  const { profile } = Route.useRouteContext();
  const navigate = useNavigate({ from: Route.fullPath });
  const casesFn = useServerFn(rfCases);
  const cases = useFinReport(
    ['payment-cases', marketId, status, kind],
    () =>
      casesFn({
        data: {
          ...(marketId ? { marketId } : {}),
          ...(status ? { status } : {}),
          ...(kind ? { kind } : {}),
        },
      }),
    true,
  );
  const setSearch = (next: Partial<ReturnType<typeof Route.useSearch>>) =>
    void navigate({ search: { marketId, status, kind, ...next } });
  return (
    <div className="space-y-5">
      <p className="max-w-3xl text-sm text-slate-600">{t.refunds.cases.intro}</p>
      <Card>
        <div className="grid gap-3 sm:grid-cols-3">
          <MarketSelect
            value={marketId}
            optional={t.refunds.common.allMarkets}
            onChange={(id) => setSearch({ marketId: id })}
          />
          <label className="block text-sm">
            <span className="mb-1 block font-medium">{t.refunds.common.status}</span>
            <select
              className="w-full rounded-md border border-slate-300 px-3 py-2"
              value={status ?? ''}
              onChange={(e) =>
                setSearch({ status: (e.target.value || undefined) as typeof status })
              }
              data-testid="case-status-filter"
            >
              <option value="">{t.refunds.common.allStatuses}</option>
              {CASE_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {t.refunds.cases.status[s]}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm">
            <span className="mb-1 block font-medium">{t.refunds.cases.kindLabel}</span>
            <select
              className="w-full rounded-md border border-slate-300 px-3 py-2"
              value={kind ?? ''}
              onChange={(e) => setSearch({ kind: (e.target.value || undefined) as typeof kind })}
              data-testid="case-kind-filter"
            >
              <option value="">{t.refunds.cases.allKinds}</option>
              {CASE_KINDS.map((k) => (
                <option key={k} value={k}>
                  {t.refunds.cases.kind[k]}
                </option>
              ))}
            </select>
          </label>
        </div>
      </Card>
      <Card title={t.refunds.cases.title}>
        <ReportState report={cases} />
        {cases.data && (
          <>
            {cases.data.length === 0 && (
              <p className="text-sm text-slate-500">{t.refunds.cases.empty}</p>
            )}
            <ul className="divide-y divide-slate-100" data-testid="payment-cases">
              {cases.data.map((c) => (
                <li
                  key={c.id}
                  className="space-y-1 py-3 text-sm"
                  data-testid={`payment-case-${c.id}`}
                  data-kind={c.kind}
                  data-order={c.orderId ?? ''}
                >
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <Link
                      to="/finance/payment-cases/$caseId"
                      params={{ caseId: c.id }}
                      className="font-medium underline"
                    >
                      {t.refunds.cases.kind[c.kind] ?? c.kind}
                    </Link>
                    <StatusBadge
                      status={c.status}
                      label={t.refunds.cases.status[c.status] ?? c.status}
                    />
                    {c.orderId && (
                      <span>
                        {t.refunds.common.order}: <OrderRef orderId={c.orderId} viewer={profile} />
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-600">
                    {t.refunds.cases.firstSeen}: <When at={c.firstSeenAt} /> ·{' '}
                    {t.refunds.cases.checks}: <bdi>{c.checkCount}</bdi>
                    {c.status !== 'RESOLVED' && (
                      <>
                        {' · '}
                        {t.refunds.cases.nextCheck}: <When at={c.nextCheckAt} />
                      </>
                    )}
                    {c.resolution && (
                      <>
                        {' · '}
                        {t.refunds.cases.resolutions[c.resolution] ?? c.resolution}
                      </>
                    )}
                  </p>
                </li>
              ))}
            </ul>
            {cases.data.length >= LIST_LIMIT && (
              <p className="mt-2 text-xs text-amber-700">
                {t.refunds.common.onlyNewest(LIST_LIMIT)}
              </p>
            )}
          </>
        )}
      </Card>
      <p className="text-sm">
        <Link to="/finance/refunds" className="underline">
          {t.refunds.links.refunds}
        </Link>
      </p>
    </div>
  );
}
