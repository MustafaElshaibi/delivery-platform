import { createFileRoute, Link, redirect, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { z } from '../../lib/zod';
import { CsvDownloadLink } from '../../components/csv';
import { ReportButton } from '../../components/report';
import {
  MarketSelect,
  Money,
  ReportState,
  useFinReport,
  useMarketChoice,
} from '../../components/finance';
import {
  FigureRow,
  IncomeWarning,
  PositionCards,
  PositionWarning,
} from '../../components/finance-reports';
import { OutgoingMoneyBanner } from '../../components/outgoing-money-banner';
import { Card } from '../../components/ui';
import { useT } from '../../i18n/i18n';
import { dayEnd, dayStart, financeCsvHref, monthStart, todayUtc } from '../../lib/finance-reports';
import { hasPermission } from '../../lib/permissions';
import {
  finFinancialPosition,
  finIncomeSummary,
  finInFlight,
  type InFlightReport,
} from '../../server/finance.functions';

export const Route = createFileRoute('/_authed/finance/overview')({
  validateSearch: z.object({ marketId: z.uuid().optional() }),
  beforeLoad: ({ context }) => {
    if (
      !hasPermission(context.profile, 'settlements.read') &&
      !hasPermission(context.profile, 'accounting.read')
    ) {
      throw redirect({ to: '/' });
    }
  },
  component: OverviewPage,
});

function OverviewPage() {
  const t = useT();
  const { marketId } = useMarketChoice(Route.useSearch().marketId);
  const navigate = useNavigate({ from: Route.fullPath });
  const { profile } = Route.useRouteContext();
  const account = hasPermission(profile, 'accounting.read');
  const settle = hasPermission(profile, 'settlements.read');
  const positionFn = useServerFn(finFinancialPosition);
  const incomeFn = useServerFn(finIncomeSummary);
  const inFlightFn = useServerFn(finInFlight);
  const today = todayUtc();
  const period = { marketId: marketId ?? '', from: monthStart(today), to: today };
  const position = useFinReport(
    ['position', marketId, today],
    () => positionFn({ data: { marketId: period.marketId, asOf: dayEnd(today) } }),
    account && Boolean(marketId),
  );
  const income = useFinReport(
    ['income', marketId, period.from, today],
    () =>
      incomeFn({
        data: { marketId: period.marketId, from: dayStart(period.from), to: dayEnd(today) },
      }),
    account && Boolean(marketId),
  );
  const inFlight = useFinReport(
    ['in-flight', marketId],
    () => inFlightFn({ data: { marketId: period.marketId } }),
    settle && Boolean(marketId),
  );
  const result = income.data;
  const canDesign = hasPermission(profile, 'branding.manage');

  return (
    <div className="space-y-5">
      <OutgoingMoneyBanner profile={profile} />
      <Card>
        <MarketSelect
          value={marketId}
          onChange={(id) => void navigate({ search: { marketId: id } })}
        />
      </Card>
      {hasPermission(profile, 'payments.read') && (
        <Card title={t.refunds.links.title}>
          <p className="mb-2 ws-body-sm text-text-muted">{t.refunds.links.intro}</p>
          <p className="flex flex-wrap gap-4 ws-body-sm">
            <Link to="/finance/refunds" search={{ marketId }} className="link">
              {t.refunds.links.refunds}
            </Link>
            <Link to="/finance/payment-cases" search={{ marketId }} className="link">
              {t.refunds.links.cases}
            </Link>
          </p>
        </Card>
      )}
      {!marketId && (
        <p className="ws-body-sm text-text-muted">{t.finance.common.pickMarketFirst}</p>
      )}
      {marketId && account && (
        <>
          <p className="ws-body-sm text-text-muted">
            {t.finance.overview.asOf}: <bdi dir="ltr">{today}</bdi>
          </p>
          <CsvDownloadLink
            key={marketId}
            href={financeCsvHref('financial-position', { marketId, asOf: dayEnd(today) })}
            fileName="finance-financial-position.csv"
            testId="csv-financial-position"
          >
            {t.finance.reports.csv}
          </CsvDownloadLink>
          <ReportButton
            question={{ report: 'financial-position', marketId, asOf: dayEnd(today) }}
            canDesign={canDesign}
          />
          <ReportState report={position} />
          {position.data && (
            <>
              <PositionWarning position={position.data} />
              <PositionCards position={position.data} period={period} />
            </>
          )}
        </>
      )}
      {marketId && settle && (
        <Card
          title={t.finance.overview.inFlight}
          actions={
            <ReportButton question={{ report: 'in-flight', marketId }} canDesign={canDesign} />
          }
        >
          <ReportState report={inFlight} />
          {inFlight.data && <InFlight report={inFlight.data} marketId={marketId} />}
        </Card>
      )}
      {marketId && account && (
        <Card title={t.finance.overview.result}>
          <p className="mb-3 ws-body-sm text-text-muted">
            {t.finance.overview.month} <bdi dir="ltr">{period.from}</bdi>
            {' – '}
            <bdi dir="ltr">{period.to}</bdi>
          </p>
          <ReportState report={income} />
          {result && (
            <>
              <IncomeWarning income={result} />
              <ul className="divide-y divide-border ws-body-sm" data-testid="month-result">
                {(
                  [
                    ['totalRevenue', result.totalRevenueMinor],
                    ['totalExpense', result.totalExpenseMinor],
                    ['operatingResult', result.operatingResultMinor],
                  ] as const
                ).map(([key, minor]) => (
                  <FigureRow key={key} label={t.finance.reports[key]} testId={`result-${key}`}>
                    <Link to="/finance/reports" search={period} className="link">
                      <Money minor={minor} currency={result.currency} exponent={result.exponent} />
                    </Link>
                  </FigureRow>
                ))}
              </ul>
              <p className="mt-3 ws-caption text-text-muted">{t.finance.reports.developmentNote}</p>
            </>
          )}
        </Card>
      )}
    </div>
  );
}

function InFlight({ report, marketId }: { report: InFlightReport; marketId: string }) {
  const t = useT();
  const money = (minor: string) => (
    <Money minor={minor} currency={report.currency} exponent={report.exponent} />
  );
  const { statements, collections } = report;
  const cases = report.cases.reduce((sum, c) => sum + c.count, 0);
  return (
    <ul className="divide-y divide-border ws-body-sm" data-testid="in-flight">
      {report.payouts.map((p) => {
        const status = p.status as 'PREPARED' | 'APPROVED' | 'PROCESSING' | 'UNKNOWN';
        return (
          <FigureRow
            key={status}
            testId={`in-flight-${status}`}
            label={`${t.finance.overview.payoutsByStatus}: ${t.finance.payoutStatus[status]}`}
          >
            <Link to="/finance/payouts" search={{ marketId, status }} className="link">
              <bdi>{p.count}</bdi> · {money(p.amountMinor)}
            </Link>
          </FigureRow>
        );
      })}
      <FigureRow label={t.finance.overview.pendingApproval} testId="in-flight-pending">
        <Link
          to="/finance/statements"
          search={{ marketId, status: 'PENDING_APPROVAL' }}
          className="link"
        >
          <bdi>{statements.pendingApprovalCount}</bdi>
        </Link>
      </FigureRow>
      {(
        [
          ['payableStatements', statements.payable],
          ['receivableStatements', statements.receivable],
        ] as const
      ).map(([key, value]) => (
        <FigureRow key={key} label={t.finance.overview[key]} testId={`in-flight-${key}`}>
          <Link to="/finance/statements" search={{ marketId }} className="link">
            <bdi>{value.count}</bdi> · {money(value.amountMinor)}
          </Link>
        </FigureRow>
      ))}
      <FigureRow label={t.finance.overview.unconfirmedCollections} testId="in-flight-collections">
        <Link to="/finance/collections" search={{ status: 'RECORDED' }} className="link">
          <bdi>{collections.count}</bdi> · {money(collections.amountMinor)}
        </Link>
      </FigureRow>
      <FigureRow label={t.finance.overview.openCases} testId="in-flight-cases">
        <Link to="/finance/cases" className="link">
          <bdi>{cases}</bdi>
          {report.escalatedCaseCount > 0 && (
            <span className="text-danger">
              {' '}
              ({t.finance.overview.escalated}: <bdi>{report.escalatedCaseCount}</bdi>)
            </span>
          )}
        </Link>
        {report.cases.map((c) => (
          <span key={c.kind} className="ws-field__hint">
            {t.finance.caseKind[c.kind] ?? c.kind}: <bdi>{c.count}</bdi>
          </span>
        ))}
      </FigureRow>
      <li className="pt-2 ws-caption text-text-muted">{t.finance.overview.returnedNote}</li>
    </ul>
  );
}
