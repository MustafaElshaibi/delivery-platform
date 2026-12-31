import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link, redirect, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { z } from '../../lib/zod';
import { CashAttentionCard } from '../../components/cash-attention';
import { CashAnswers } from '../../components/cash-answers';
import { CashReview } from '../../components/cash-review';
import { useMarketChoice } from '../../components/finance';
import { ReportButton } from '../../components/report';
import { Alert, Card, Loading, StatusTag } from '../../components/ui';
import { useDescribeError, useT } from '../../i18n/i18n';
import { formatAge } from '../../lib/delivery-labels';
import { formatMinor } from '../../lib/money';
import { hasPermission } from '../../lib/permissions';
import { cashReconciliation } from '../../server/cash.functions';
import { policySubjects, policyView } from '../../server/policies.functions';

/**
 * Courier cash reconciliation (T-SETTLEMENT-003): per courier, cash in hand next to the books,
 * unsettled shortages and the oldest cash against the remittance policy; below, the differences
 * waiting for a four-eyes review. Read with courier_cash.read; settle with courier_cash.record.
 */
export const Route = createFileRoute('/_authed/cash-reconciliation')({
  validateSearch: z.object({ marketId: z.uuid().optional() }),
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'courier_cash.read')) throw redirect({ to: '/' });
  },
  component: CashReconciliationPage,
});

function CashReconciliationPage() {
  const t = useT();
  const describe = useDescribeError();
  const { marketId } = useMarketChoice(Route.useSearch().marketId);
  const { profile } = Route.useRouteContext();
  const navigate = useNavigate({ from: Route.fullPath });
  const subjectsFn = useServerFn(policySubjects);
  const markets = useQuery({
    queryKey: ['admin-policy-subjects', 'MARKET'],
    queryFn: () => subjectsFn({ data: { scope: 'MARKET' } }),
  });
  return (
    <div className="space-y-6">
      <h1 className="ws-title-lg">{t.recon.title}</h1>
      <p className="max-w-3xl ws-body-sm text-text-muted">{t.recon.intro}</p>
      <Card>
        <label htmlFor="recon-market" className="ws-field__label">
          {t.recon.market}
        </label>
        {markets.data && !markets.data.ok ? (
          <Alert>{describe(markets.data.error)}</Alert>
        ) : (
          <select
            id="recon-market"
            value={marketId ?? ''}
            onChange={(e) =>
              e.target.value && void navigate({ search: { marketId: e.target.value } })
            }
            className="ws-input max-w-md"
          >
            <option value="">{t.recon.chooseMarket}</option>
            {markets.data?.ok &&
              markets.data.value.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
          </select>
        )}
      </Card>
      {marketId && (
        <MarketCash
          marketId={marketId}
          canDecide={hasPermission(profile, 'courier_cash.record')}
          canDesign={hasPermission(profile, 'branding.manage')}
          viewerId={profile.id}
        />
      )}
    </div>
  );
}

function MarketCash({
  marketId,
  canDecide,
  canDesign,
  viewerId,
}: {
  marketId: string;
  canDecide: boolean;
  canDesign: boolean;
  viewerId: string;
}) {
  const t = useT();
  const describe = useDescribeError();
  const reportFn = useServerFn(cashReconciliation);
  const viewFn = useServerFn(policyView);
  const report = useQuery({
    queryKey: ['admin-cash-reconciliation', marketId],
    queryFn: () => reportFn({ data: { marketId } }),
    staleTime: 0,
  });
  // The currency's minor digits come with the policy view of the market's cash limit.
  const limit = useQuery({
    queryKey: ['admin-policy', 'courier.cash_limit', 'MARKET', marketId],
    queryFn: () =>
      viewFn({ data: { key: 'courier.cash_limit', scope: 'MARKET', subjectId: marketId } }),
  });
  if (report.isPending || limit.isPending) {
    return <Loading shape="table">{t.common.loading}</Loading>;
  }
  if (report.data && !report.data.ok) return <Alert>{describe(report.data.error)}</Alert>;
  // Without the currency's digits every amount would read a hundred times too big.
  if (limit.data && !limit.data.ok) return <Alert>{describe(limit.data.error)}</Alert>;
  if (!report.data?.ok || !limit.data?.ok) return null;
  const exponent = limit.data.value.currencyExponent ?? 0;
  const r = report.data.value;
  const money = (minor: string) => (
    <bdi dir="ltr">
      {formatMinor(minor, exponent)} {r.currency}
    </bdi>
  );

  return (
    <>
      <Card
        title={t.recon.couriers}
        actions={
          <ReportButton
            question={{ report: 'cash-reconciliation', marketId }}
            canDesign={canDesign}
          />
        }
      >
        <p className="mb-3 ws-body-sm text-text-muted" data-testid="recon-policy">
          {t.recon.dueAfter(r.dueAfterHours)}
        </p>
        {r.rows.length === 0 ? (
          <p className="ws-body-sm text-text-muted">{t.recon.noCouriers}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="ws-table" data-testid="recon-table">
              <thead>
                <tr>
                  <th>{t.recon.courier}</th>
                  <th className="ws-end">{t.recon.held}</th>
                  <th className="ws-end">{t.recon.books}</th>
                  <th className="ws-end">{t.recon.difference}</th>
                  <th className="ws-end">{t.recon.openShortage}</th>
                  <th>{t.recon.oldest}</th>
                  <th>{t.recon.state}</th>
                </tr>
              </thead>
              <tbody>
                {r.rows.map((row) => (
                  <tr key={row.courierId} data-testid={`recon-${row.courierId}`}>
                    <td>
                      <Link to="/courier-cash" search={{ id: row.courierId }} className="link">
                        {row.courierName || row.courierId}
                      </Link>
                    </td>
                    <td className="ws-end whitespace-nowrap" data-testid="recon-held">
                      {money(row.heldMinor)}
                    </td>
                    <td className="ws-end whitespace-nowrap">{money(row.booksMinor)}</td>
                    <td
                      className={`ws-end whitespace-nowrap ${row.differenceMinor === '0' ? '' : 'text-warning'}`}
                      data-testid="recon-difference"
                    >
                      {money(row.differenceMinor)}
                    </td>
                    <td className="ws-end whitespace-nowrap" data-testid="recon-open-shortage">
                      {money(row.openShortageMinor)}
                    </td>
                    <td>
                      {row.oldestHeldAt ? formatAge(t, row.oldestHeldAt) : t.recon.nothingHeld}
                    </td>
                    <td data-status={row.overdue ? 'OVERDUE' : 'ON_TIME'}>
                      <StatusTag status={row.overdue ? 'OVERDUE' : 'ON_TIME'}>
                        {row.overdue ? t.recon.overdue : t.recon.onTime}
                      </StatusTag>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {r.rows.some((row) => row.differenceMinor !== '0') && (
          <p className="mt-3 ws-caption text-warning">{t.cash.booksDiffer}</p>
        )}
      </Card>
      <CashAttentionCard marketId={marketId} canReview={canDecide} viewerId={viewerId} />
      <Card title={t.recon.review}>
        <CashReview
          marketId={marketId}
          exponent={exponent}
          canDecide={canDecide}
          viewerId={viewerId}
        />
      </Card>
      <Card title={t.cashAnswers.title}>
        <CashAnswers marketId={marketId} exponent={exponent} canRecord={canDecide} />
      </Card>
    </>
  );
}
