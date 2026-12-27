import { createFileRoute, Link, redirect, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { Fragment, type ReactNode, useState } from 'react';
import { z } from '../../lib/zod';
import { CsvDownloadLink } from '../../components/csv';
import {
  MarketSelect,
  Money,
  ReportState,
  useFinReport,
  useMarketChoice,
} from '../../components/finance';
import {
  ExplainedAmount,
  FigureRow,
  IncomeWarning,
  useAccountName,
} from '../../components/finance-reports';
import { ReportButton } from '../../components/report';
import { Alert, Card, TextField } from '../../components/ui';
import { useT } from '../../i18n/i18n';
import {
  dayEnd,
  dayStart,
  type FinanceCsvReport,
  financeCsvHref,
  monthStart,
  todayUtc,
} from '../../lib/finance-reports';
import { hasPermission } from '../../lib/permissions';
import {
  finIncomeSummary,
  finMovements,
  finPayoutReport,
  type IncomeSummary,
  type Movements,
  type PayoutReport,
} from '../../server/finance.functions';

export const Route = createFileRoute('/_authed/finance/reports')({
  validateSearch: z.object({
    marketId: z.uuid().optional(),
    from: z.iso.date().optional().catch(undefined),
    to: z.iso.date().optional().catch(undefined),
  }),
  beforeLoad: ({ context }) => {
    if (
      !hasPermission(context.profile, 'settlements.read') &&
      !hasPermission(context.profile, 'accounting.read')
    ) {
      throw redirect({ to: '/' });
    }
  },
  component: ReportsPage,
});

interface Period {
  marketId: string;
  from: string;
  to: string;
}

function ReportsPage() {
  const t = useT();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { profile } = Route.useRouteContext();
  const account = hasPermission(profile, 'accounting.read');
  const settle = hasPermission(profile, 'settlements.read');
  const incomeFn = useServerFn(finIncomeSummary);
  const movementsFn = useServerFn(finMovements);
  const payoutsFn = useServerFn(finPayoutReport);
  const to = search.to ?? todayUtc();
  const from = search.from ?? monthStart(to);
  const { marketId } = useMarketChoice(search.marketId);
  const period = { marketId: marketId ?? '', from, to };
  const data = { marketId: period.marketId, from: dayStart(from), to: dayEnd(to) };
  const key = [marketId, from, to];
  const income = useFinReport(
    ['income', ...key],
    () => incomeFn({ data }),
    account && Boolean(marketId),
  );
  const movements = useFinReport(
    ['movements', ...key],
    () => movementsFn({ data }),
    account && Boolean(marketId),
  );
  const payouts = useFinReport(
    ['payout-report', ...key],
    () => payoutsFn({ data }),
    settle && Boolean(marketId),
  );
  const csv = (report: FinanceCsvReport) => (
    <CsvDownloadLink
      // A new period or market forgets an earlier failure.
      key={financeCsvHref(report, data)}
      href={financeCsvHref(report, data)}
      fileName={`finance-${report}.csv`}
      testId={`csv-${report}`}
    >
      {t.finance.reports.csv}
    </CsvDownloadLink>
  );
  const document = (report: 'income-summary' | 'movements' | 'payouts') => (
    <ReportButton
      question={{ report, ...data }}
      csvHref={financeCsvHref(report, data)}
      canDesign={hasPermission(profile, 'branding.manage')}
    />
  );
  const set = (change: Partial<Period>) =>
    void navigate({ search: (now) => ({ ...now, ...change }), replace: true });

  return (
    <div className="space-y-5">
      <Card>
        <div className="grid gap-3 sm:grid-cols-3">
          <MarketSelect value={marketId} onChange={(id) => set({ marketId: id })} />
          <TextField
            label={t.finance.reports.from}
            type="date"
            value={from}
            onChange={(e) => e.target.value && set({ from: e.target.value })}
          />
          <TextField
            label={t.finance.reports.to}
            type="date"
            value={to}
            onChange={(e) => e.target.value && set({ to: e.target.value })}
          />
        </div>
        <p className="mt-3 ws-body-sm text-warning" data-testid="development-note">
          {t.finance.reports.developmentNote}
        </p>
      </Card>
      {!marketId && (
        <p className="ws-body-sm text-text-muted">{t.finance.common.pickMarketFirst}</p>
      )}
      {marketId && account && (
        <>
          <Card title={t.finance.reports.incomeSummary} actions={document('income-summary')}>
            {csv('income-summary')}
            <ReportState report={income} />
            {income.data && <Income report={income.data} period={period} />}
          </Card>
          <Card title={t.finance.reports.movements} actions={document('movements')}>
            {csv('movements')}
            <ReportState report={movements} />
            {movements.data && <MovementTable report={movements.data} period={period} />}
          </Card>
        </>
      )}
      {marketId && settle && (
        <Card title={t.finance.reports.payoutReport} actions={document('payouts')}>
          {csv('payouts')}
          <ReportState report={payouts} />
          {payouts.data && <Payouts report={payouts.data} />}
        </Card>
      )}
    </div>
  );
}

function useKindName() {
  const t = useT();
  return (k: { kind: string; reversal: boolean }) => {
    const name = t.finance.ledgerKind[k.kind] ?? k.kind;
    return k.reversal ? `${name} (${t.finance.reports.reversal})` : name;
  };
}

/** Which account lines are opened to show their ledger kinds. */
function useOpened() {
  const [opened, setOpened] = useState<string[]>([]);
  return {
    has: (code: string) => opened.includes(code),
    toggle: (code: string) =>
      setOpened((now) => (now.includes(code) ? now.filter((c) => c !== code) : [...now, code])),
  };
}

function KindToggle({
  open,
  onClick,
  children,
}: {
  open: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  const t = useT();
  return (
    <button
      type="button"
      aria-expanded={open}
      title={t.finance.reports.showKinds}
      className="text-start"
      onClick={onClick}
    >
      <span aria-hidden="true">{open ? '▾ ' : '+ '}</span>
      {children}
    </button>
  );
}

const thEnd = 'ws-end';
const tdEnd = 'ws-end whitespace-nowrap';

function Income({ report, period }: { report: IncomeSummary; period: Period }) {
  const t = useT();
  const name = useAccountName();
  const kindName = useKindName();
  const opened = useOpened();
  const money = (minor: string) => (
    <Money minor={minor} currency={report.currency} exponent={report.exponent} />
  );
  return (
    <div className="mt-3 space-y-3">
      <IncomeWarning income={report} />
      {report.lines.length === 0 ? (
        <p className="ws-body-sm text-text-muted">{t.finance.reports.empty}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="ws-table" data-testid="income-table">
            <thead>
              <tr>
                <th>{t.finance.reports.account}</th>
                <th className={thEnd}>{t.finance.reports.net}</th>
              </tr>
            </thead>
            <tbody>
              {report.lines.map((line) => (
                <Fragment key={line.code}>
                  <tr data-testid={`income-${line.code}`}>
                    <td>
                      <KindToggle
                        open={opened.has(line.code)}
                        onClick={() => opened.toggle(line.code)}
                      >
                        {name(line)}
                      </KindToggle>
                    </td>
                    <td className={tdEnd}>
                      <ExplainedAmount account={line} period={period}>
                        {money(line.netMinor)}
                      </ExplainedAmount>
                    </td>
                  </tr>
                  {opened.has(line.code) &&
                    line.kinds.map((k) => (
                      <tr key={`${k.kind}:${k.reversal}`} className="text-text-muted">
                        <td className="ps-6">
                          {kindName(k)} · <bdi>{k.transactionCount}</bdi>
                        </td>
                        <td className={tdEnd}>{money(k.netMinor)}</td>
                      </tr>
                    ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ul className="divide-y divide-border ws-body-sm" data-testid="income-totals">
        {(
          [
            ['totalRevenue', report.totalRevenueMinor],
            ['totalExpense', report.totalExpenseMinor],
            ['operatingResult', report.operatingResultMinor],
            ['otherAccounts', report.check.otherAccountsNetDebitMinor],
          ] as const
        ).map(([key, minor]) => (
          <FigureRow key={key} label={t.finance.reports[key]} testId={`total-${key}`}>
            {money(minor)}
          </FigureRow>
        ))}
      </ul>
      {report.check.balanced && (
        <p className="ws-caption text-success" data-testid="income-agrees">
          {t.finance.reports.agrees}
        </p>
      )}
    </div>
  );
}

function MovementTable({ report, period }: { report: Movements; period: Period }) {
  const t = useT();
  const name = useAccountName();
  const kindName = useKindName();
  const opened = useOpened();
  const money = (minor: string) => (
    <Money minor={minor} currency={report.currency} exponent={report.exponent} />
  );
  if (report.accounts.length === 0) {
    return <p className="mt-3 ws-body-sm text-text-muted">{t.finance.reports.empty}</p>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="ws-table" data-testid="movements-table">
        <thead>
          <tr>
            <th>{t.finance.reports.account}</th>
            <th className={thEnd}>{t.finance.reports.opening}</th>
            <th className={thEnd}>{t.finance.reports.debit}</th>
            <th className={thEnd}>{t.finance.reports.credit}</th>
            <th className={thEnd}>{t.finance.reports.closing}</th>
          </tr>
        </thead>
        <tbody>
          {report.accounts.map((a) => (
            <Fragment key={a.code}>
              <tr data-testid={`movement-${a.code}`}>
                <td>
                  <KindToggle open={opened.has(a.code)} onClick={() => opened.toggle(a.code)}>
                    {name(a)}
                  </KindToggle>
                </td>
                <td className={tdEnd}>{money(a.openingMinor)}</td>
                <td className={tdEnd}>{money(a.periodDebitMinor)}</td>
                <td className={tdEnd}>{money(a.periodCreditMinor)}</td>
                <td className={tdEnd}>
                  <ExplainedAmount account={a} period={period}>
                    {money(a.closingMinor)}
                  </ExplainedAmount>
                </td>
              </tr>
              {opened.has(a.code) &&
                a.kinds.map((k) => (
                  <tr key={`${k.kind}:${k.reversal}`} className="text-text-muted">
                    <td className="ps-6" colSpan={2}>
                      {kindName(k)} · <bdi>{k.transactionCount}</bdi>
                    </td>
                    <td className={tdEnd}>{money(k.debitMinor)}</td>
                    <td className={tdEnd}>{money(k.creditMinor)}</td>
                    <td />
                  </tr>
                ))}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Payouts({ report }: { report: PayoutReport }) {
  const t = useT();
  const r = t.finance.reports;
  const money = (minor: string | null | undefined) =>
    minor === null || minor === undefined ? (
      '—'
    ) : (
      <Money minor={minor} currency={report.currency} exponent={report.exponent} />
    );
  const groupLabel = (g: { stream: string; partyType: string; method: string }) =>
    [t.finance.streamName[g.stream] ?? g.stream, t.finance.method[g.method] ?? g.method].join(
      ' · ',
    );
  return (
    <div className="mt-3 space-y-4 ws-body-sm">
      {!report.matches && (
        <div data-testid="ledger-mismatch">
          <Alert>{r.mismatch}</Alert>
        </div>
      )}
      {(
        [
          ['settled', report.settled],
          ['returned', report.returned],
        ] as const
      ).map(([key, groups]) => (
        <section key={key}>
          <h3 className="font-semibold">{r[key]}</h3>
          {groups.length === 0 ? (
            <p className="text-text-muted">{r.empty}</p>
          ) : (
            <ul className="divide-y divide-border" data-testid={`payouts-${key}`}>
              {groups.map((g) => (
                <FigureRow key={`${g.stream}:${g.partyType}:${g.method}`} label={groupLabel(g)}>
                  <bdi>{g.count}</bdi> · {money(g.amountMinor)}
                  {'feeMinor' in g && (
                    <span className="ws-field__hint">
                      {r.fee}: {money(g.feeMinor as string)}
                    </span>
                  )}
                </FigureRow>
              ))}
            </ul>
          )}
        </section>
      ))}
      <section>
        <h3 className="font-semibold">{r.collections}</h3>
        {report.collections.length === 0 ? (
          <p className="text-text-muted">{r.empty}</p>
        ) : (
          <ul className="divide-y divide-border" data-testid="payouts-collections">
            {report.collections.map((c) => (
              <FigureRow key={c.channel} label={t.finance.method[c.channel] ?? c.channel}>
                <bdi>{c.count}</bdi> · {money(c.amountMinor)}
              </FigureRow>
            ))}
          </ul>
        )}
      </section>
      <section>
        <h3 className="font-semibold">{r.ledgerCheck}</h3>
        <div className="overflow-x-auto">
          <table className="ws-table" data-testid="ledger-check">
            <thead>
              <tr>
                <th />
                <th className={thEnd}>{r.reportSide}</th>
                <th className={thEnd}>{r.ledgerSide}</th>
                <th className={thEnd} />
              </tr>
            </thead>
            <tbody>
              {report.ledgerCheck.map((c) => (
                <tr key={c.check} data-testid={`check-${c.check}`} data-matches={c.matches}>
                  <td>{r.checkName[c.check] ?? c.check}</td>
                  <td className={tdEnd}>{money(c.reportMinor)}</td>
                  <td className={tdEnd}>{money(c.ledgerMinor)}</td>
                  <td className={`${tdEnd} ${c.matches ? 'text-success' : 'text-danger'}`}>
                    {c.matches ? r.matches : r.differs}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {report.differences.length > 0 && (
        <section data-testid="differences">
          <h3 className="font-semibold">
            {r.differences} (<bdi>{report.differenceCount}</bdi>)
          </h3>
          <ul className="divide-y divide-border">
            {report.differences.map((d) => (
              <FigureRow
                key={`${d.check}:${d.ledgerTransactionId}:${d.recordId ?? ''}`}
                label={
                  <>
                    {r.checkName[d.check] ?? d.check}: {r.resultName[d.result] ?? d.result}
                    <span className="ws-field__hint">
                      {r.ledgerTransaction}: <bdi dir="ltr">{d.ledgerTransactionId}</bdi>
                      {d.recordId && (
                        <>
                          {' '}
                          · {r.record}:{' '}
                          {d.check === 'COLLECTION' ? (
                            <bdi dir="ltr">{d.recordId}</bdi>
                          ) : (
                            <Link
                              to="/finance/payouts/$payoutId"
                              params={{ payoutId: d.recordId }}
                              className="link"
                            >
                              <bdi dir="ltr">{d.recordId}</bdi>
                            </Link>
                          )}
                        </>
                      )}
                    </span>
                  </>
                }
              >
                <span className="block">
                  {r.reportSide}: {money(d.reportMinor)}
                </span>
                <span className="block">
                  {r.ledgerSide}: {money(d.ledgerMinor)}
                </span>
              </FigureRow>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
