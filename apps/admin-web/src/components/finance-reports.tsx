import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { useLocale, useT } from '../i18n/i18n';
import { drillDown, groupAccounts } from '../lib/finance-reports';
import type { FinancialPosition, IncomeSummary } from '../server/finance.functions';
import { Money } from './finance';
import { Alert, Card } from './ui';

interface Period {
  marketId: string;
  from: string;
  to: string;
}

/** An account name in the reader's language; the API sends the chart code when it has no name. */
export function useAccountName() {
  const ar = useLocale() === 'ar';
  return (a: { nameEn: string; nameAr: string }) => (ar ? a.nameAr : a.nameEn);
}

/** An amount that links to the ledger report which explains it. */
export function ExplainedAmount({
  account,
  period,
  children,
}: {
  account: { code: string; ownerType: string };
  period: Period;
  children: ReactNode;
}) {
  const search = drillDown(account, period);
  return search ? (
    <Link to="/ledger-reports" search={search} className="underline">
      {children}
    </Link>
  ) : (
    <>{children}</>
  );
}

/** A failed balance check is never left as a plain number. */
export function PositionWarning({ position }: { position: FinancialPosition }) {
  const t = useT();
  if (position.balanced) return null;
  return (
    <div data-testid="position-warning">
      <Alert>
        {t.finance.overview.notBalanced}
        {position.unclassified.length > 0 && (
          <span className="block">
            {t.finance.overview.unclassified}:{' '}
            <bdi dir="ltr">{position.unclassified.map((u) => u.code).join(', ')}</bdi>
          </span>
        )}
      </Alert>
    </div>
  );
}

export function IncomeWarning({ income }: { income: IncomeSummary }) {
  const t = useT();
  if (income.check.balanced) return null;
  return (
    <div data-testid="income-warning">
      <Alert>
        {t.finance.overview.resultNotBalanced}
        {income.unclassified.length > 0 && (
          <span className="block">
            {t.finance.overview.unclassified}:{' '}
            <bdi dir="ltr">{income.unclassified.map((u) => u.code).join(', ')}</bdi>
          </span>
        )}
      </Alert>
    </div>
  );
}

/** One line of a card: a label and its figure. */
export function FigureRow({
  label,
  children,
  testId,
}: {
  label: ReactNode;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-2 py-1" data-testid={testId}>
      <span>{label}</span>
      <span className="text-end">{children}</span>
    </li>
  );
}

/** The overview cards of the financial position: one per group of accounts. */
export function PositionCards({
  position,
  period,
}: {
  position: FinancialPosition;
  period: Period;
}) {
  const t = useT();
  const name = useAccountName();
  const groups = groupAccounts(position.accounts);
  const money = (minor: string) => (
    <Money minor={minor} currency={position.currency} exponent={position.exponent} />
  );
  const cards = ['cash', 'owedByPlatform', 'owedToPlatform', 'suspense', 'other'] as const;
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {cards
        .filter((card) => card !== 'other' || groups.other.length > 0)
        .map((card) => (
          <Card key={card} title={t.finance.overview[card]}>
            {groups[card].length === 0 ? (
              <p className="text-sm text-slate-500">{t.finance.overview.noEntries}</p>
            ) : (
              <ul className="divide-y divide-slate-100 text-sm" data-testid={`card-${card}`}>
                {groups[card].map((a) => (
                  <FigureRow key={a.code} label={name(a)} testId={`account-${a.code}`}>
                    <ExplainedAmount account={a} period={period}>
                      {money(a.balanceMinor)}
                    </ExplainedAmount>
                    {a.contraMinor !== '0' && (
                      <span className="block text-xs text-amber-700">
                        {t.finance.overview.contra}: {money(a.contraMinor)}
                      </span>
                    )}
                  </FigureRow>
                ))}
              </ul>
            )}
          </Card>
        ))}
    </div>
  );
}
