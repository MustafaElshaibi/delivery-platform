import { createFileRoute, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useEffect, useRef, useState } from 'react';
import { saveFile } from '../../components/csv';
import { ReportState } from '../../components/finance';
import { Alert, Button, Card, TextField } from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { dayEnd, dayStart, ledgerReportSearch } from '../../lib/finance-reports';
import { fetchCsv, isEmptyReport } from '../../lib/ledger-report-view';
import { formatMinor } from '../../lib/money';
import { hasPermission } from '../../lib/permissions';
import {
  type AccountStatement,
  type BalanceReport,
  ledgerReport,
  type PartyStatement,
  type SuspenseReport,
} from '../../server/ledger-reports.functions';

export const Route = createFileRoute('/_authed/ledger-reports')({
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'accounting.read')) throw redirect({ to: '/' });
  },
  validateSearch: ledgerReportSearch,
  component: LedgerReportsPage,
});

type Kind =
  'account' | 'merchant' | 'courier' | 'custody' | 'receivables' | 'payables' | 'suspense';
type Result =
  | { kind: 'account'; data: AccountStatement }
  | { kind: 'merchant' | 'courier'; data: PartyStatement }
  | { kind: 'custody' | 'receivables' | 'payables'; data: BalanceReport }
  | { kind: 'suspense'; data: SuspenseReport };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const today = () => new Date().toISOString().slice(0, 10);

function LedgerReportsPage() {
  const ar = useLocale() === 'ar';
  const label = (en: string, arabic: string) => (ar ? arabic : en);
  const run = useServerFn(ledgerReport);
  const describe = useDescribeError();
  const t = useT();
  // A link from the finance pages fills the form and runs the report once.
  const linked = Route.useSearch();
  const [kind, setKind] = useState<Kind>(linked.report ?? 'account');
  const [marketId, setMarketId] = useState(linked.marketId ?? '');
  const [from, setFrom] = useState(
    linked.from ?? new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10),
  );
  const [to, setTo] = useState(linked.to ?? today());
  const [ownerType, setOwnerType] = useState<string>(linked.ownerType ?? '');
  const [accountId, setAccountId] = useState('');
  const [code, setCode] = useState(linked.code ?? '');
  const [ownerId, setOwnerId] = useState(linked.ownerId ?? '');
  const [partyId, setPartyId] = useState(linked.partyId ?? '');
  const [includeZero, setIncludeZero] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState('');
  // Only the answer of the latest run is shown.
  const latest = useRef(0);
  const retry = useRef(false);

  const isParty = kind === 'merchant' || kind === 'courier';
  const isBalance = kind === 'custody' || kind === 'receivables' || kind === 'payables';
  const nextCursor = result && 'nextCursor' in result.data ? result.data.nextCursor : null;

  const request = (cursor?: string) => {
    const page = { cursor, limit: 100 };
    if (kind === 'account')
      return run({
        data: {
          report: 'account',
          marketId,
          from: dayStart(from),
          to: dayEnd(to),
          accountId: accountId || undefined,
          code: code || undefined,
          ownerId: ownerId || undefined,
          ...page,
        },
      });
    if (isParty)
      return run({
        data: {
          report: kind as 'merchant' | 'courier',
          marketId,
          from: dayStart(from),
          to: dayEnd(to),
          partyId,
        },
      });
    if (isBalance)
      return run({
        data: {
          report: kind as 'custody' | 'receivables' | 'payables',
          marketId,
          asOf: dayEnd(to),
          ownerId: ownerId || undefined,
          ownerType: (ownerType || undefined) as typeof linked.ownerType,
          includeZero,
          ...page,
        },
      });
    return run({
      data: { report: 'suspense', marketId, from: dayStart(from), to: dayEnd(to), ...page },
    });
  };

  /** Forgets what was shown, when the question changes. */
  const reset = () => {
    latest.current += 1;
    setResult(null);
    setError('');
    setDownloadError('');
    setLoading(false);
  };

  /** A missing identifier is named here: the server function would only throw. */
  const missing = () => {
    if (!UUID.test(marketId)) return label('Enter a valid market ID.', 'أدخل معرف سوق صالحًا.');
    if (isParty && !UUID.test(partyId))
      return label('Enter a valid party ID.', 'أدخل معرف طرف صالحًا.');
    return '';
  };

  const search = async (more = false) => {
    const ticket = ++latest.current;
    retry.current = more;
    setError('');
    setDownloadError('');
    if (!more) setResult(null);
    const problem = missing();
    if (problem) {
      setError(problem);
      return;
    }
    setLoading(true);
    let res;
    try {
      res = await request(more && nextCursor ? nextCursor : undefined);
    } catch {
      if (ticket !== latest.current) return;
      setLoading(false);
      setError(t.common.unexpected('UNEXPECTED'));
      return;
    }
    if (ticket !== latest.current) return;
    setLoading(false);
    if (!res.ok) {
      setError(describe(res.error));
      return;
    }
    const value = res.value as Result['data'];
    if (more && result && 'entries' in result.data && 'entries' in value) {
      setResult({
        ...result,
        data: { ...value, entries: [...result.data.entries, ...value.entries] },
      } as Result);
    } else if (more && result && 'items' in result.data && 'items' in value) {
      setResult({
        ...result,
        data: { ...value, items: [...result.data.items, ...value.items] },
      } as Result);
    } else {
      setResult({ kind, data: value } as Result);
    }
  };

  const autoRun = useRef(Boolean(linked.report && linked.marketId));
  useEffect(() => {
    if (!autoRun.current) return;
    autoRun.current = false;
    void search();
  });

  const download = async () => {
    setDownloadError('');
    const problem = missing();
    if (problem) {
      setDownloadError(problem);
      return;
    }
    const params = new URLSearchParams({ report: kind, marketId });
    if (isBalance) params.set('asOf', dayEnd(to));
    else {
      params.set('from', dayStart(from));
      params.set('to', dayEnd(to));
    }
    if (kind === 'account') {
      if (accountId) params.set('accountId', accountId);
      if (code) params.set('code', code);
    }
    if (ownerId && (kind === 'account' || isBalance)) params.set('ownerId', ownerId);
    if (isParty) params.set('partyId', partyId);
    if (isBalance && ownerType) params.set('ownerType', ownerType);
    if (isBalance && includeZero) params.set('includeZero', 'true');
    setDownloading(true);
    const file = await fetchCsv(`/api/ledger-reports/csv?${params}`);
    setDownloading(false);
    if (!file.ok) {
      setDownloadError(describe(file.error));
      return;
    }
    saveFile(file.blob, `ledger-${kind}.csv`);
  };

  const exponent = result?.data.exponent ?? 2;
  const money = (minor: string) => formatMinor(minor, exponent);
  const kinds: [Kind, string, string][] = [
    ['account', 'Account statement', 'كشف حساب'],
    ['merchant', 'Merchant statement', 'كشف التاجر'],
    ['courier', 'Courier statement', 'كشف المندوب'],
    ['custody', 'Cash custody', 'عهدة النقد'],
    ['receivables', 'Receivables', 'الذمم المدينة'],
    ['payables', 'Payables', 'الذمم الدائنة'],
    ['suspense', 'Suspense and discrepancies', 'الحسابات المعلقة والفروقات'],
  ];

  return (
    <div dir={ar ? 'rtl' : 'ltr'} className="space-y-5">
      <h1 className="ws-title-lg">{label('Ledger reports', 'تقارير دفتر الأستاذ')}</h1>
      <p className="ws-body-sm ws-muted">
        {label(
          'Read-only reports from posted ledger entries. One market and one currency per report.',
          'تقارير للقراءة فقط من قيود الدفتر المرحّلة. كل تقرير لسوق واحد وعملة واحدة.',
        )}
      </p>
      <Card title={label('Report scope', 'نطاق التقرير')}>
        <div className="space-y-3">
          <label className="ws-field">
            <span className="ws-field__label">{label('Report', 'التقرير')}</span>
            <select
              className="ws-input"
              value={kind}
              onChange={(e) => {
                setKind(e.target.value as Kind);
                reset();
              }}
            >
              {kinds.map(([value, en, arabic]) => (
                <option key={value} value={value}>
                  {label(en, arabic)}
                </option>
              ))}
            </select>
          </label>
          <TextField
            label={label('Market ID', 'معرف السوق')}
            value={marketId}
            onChange={(e) => setMarketId(e.target.value)}
          />
          {!isBalance && (
            <TextField
              label={label('From', 'من')}
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          )}
          <TextField
            label={isBalance ? label('As of', 'حتى تاريخ') : label('To', 'إلى')}
            type="date"
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
          {kind === 'account' && (
            <>
              <TextField
                label={label('Account ID', 'معرف الحساب')}
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
              />
              <TextField
                label={label('or chart code', 'أو رمز الحساب')}
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </>
          )}
          {(kind === 'account' || isBalance) && (
            <TextField
              label={label('Owner ID (optional)', 'معرف المالك (اختياري)')}
              value={ownerId}
              onChange={(e) => setOwnerId(e.target.value)}
            />
          )}
          {isBalance && (
            <label className="ws-field">
              <span className="ws-field__label">{label('Owner type', 'نوع المالك')}</span>
              <select
                className="ws-input"
                value={ownerType}
                onChange={(e) => setOwnerType(e.target.value)}
              >
                <option value="">{label('All', 'الكل')}</option>
                <option value="MERCHANT">{label('Merchant', 'تاجر')}</option>
                <option value="COURIER">{label('Courier', 'مندوب')}</option>
                <option value="CUSTOMER">{label('Customer', 'عميل')}</option>
              </select>
            </label>
          )}
          {isParty && (
            <TextField
              label={
                kind === 'merchant'
                  ? label('Merchant ID', 'معرف التاجر')
                  : label('Courier ID', 'معرف المندوب')
              }
              value={partyId}
              onChange={(e) => setPartyId(e.target.value)}
            />
          )}
          {isBalance && (
            <label className="ws-choice">
              <input
                type="checkbox"
                checked={includeZero}
                onChange={(e) => setIncludeZero(e.target.checked)}
              />
              {label('Include zero balances', 'تضمين الأرصدة الصفرية')}
            </label>
          )}
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void search()}>{label('Run report', 'عرض التقرير')}</Button>
            <Button variant="ghost" onClick={() => void download()} disabled={downloading}>
              {label('Download CSV', 'تنزيل CSV')}
            </Button>
          </div>
        </div>
      </Card>
      {downloadError && (
        <div data-testid="csv-error">
          <Alert>{downloadError}</Alert>
        </div>
      )}
      <ReportState
        report={{ data: null, loading, error, refetch: () => void search(retry.current) }}
      />
      {result && (
        <Card title={label('Result', 'النتيجة')}>
          <p data-testid="report-currency">
            {label('Currency', 'العملة')}: {result.data.currency}
          </p>
          {isEmptyReport(result.data) && (
            <p className="ws-body-sm text-text-muted" data-testid="report-empty">
              {label(
                'No posted entries match this report.',
                'لا توجد قيود مرحّلة تطابق هذا التقرير.',
              )}
            </p>
          )}
          {result.kind === 'account' && (
            <>
              <p>
                {ar ? result.data.account.nameAr : result.data.account.nameEn} (
                {result.data.account.code})
              </p>
              <p>
                {label('Opening balance', 'الرصيد الافتتاحي')}:{' '}
                {money(result.data.account.openingMinor)}
              </p>
              <p>
                {label('Closing balance', 'الرصيد الختامي')}:{' '}
                {money(result.data.account.closingMinor)}
              </p>
              <EntryTable entries={result.data.entries} ar={ar} money={money} />
            </>
          )}
          {(result.kind === 'merchant' || result.kind === 'courier') && (
            <>
              <p>
                {label(
                  'Net position (positive: owes the platform)',
                  'صافي المركز (موجب: مدين للمنصة)',
                )}
                : {money(result.data.netPositionMinor)}
              </p>
              <SummaryTable accounts={result.data.accounts} ar={ar} money={money} />
            </>
          )}
          {isBalanceResult(result) && (
            <>
              <p>
                {label('Rows', 'عدد الصفوف')}: {result.data.totalCount} ·{' '}
                {label('Total', 'الإجمالي')}: {money(result.data.totalBalanceMinor)}
              </p>
              <div className="overflow-x-auto">
                <table className="ws-table">
                  <thead>
                    <tr>
                      <th>{label('Account', 'الحساب')}</th>
                      <th>{label('Owner', 'المالك')}</th>
                      <th>{label('Debit', 'مدين')}</th>
                      <th>{label('Credit', 'دائن')}</th>
                      <th>{label('Balance', 'الرصيد')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.data.items.map((item) => (
                      <tr key={item.accountId}>
                        <td>{ar ? item.nameAr : item.nameEn}</td>
                        <td>
                          <bdi>{item.ownerId ?? '-'}</bdi>
                        </td>
                        <td>{money(item.debitMinor)}</td>
                        <td>{money(item.creditMinor)}</td>
                        <td>{money(item.balanceMinor)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          {result.kind === 'suspense' && (
            <>
              <SummaryTable accounts={result.data.accounts} ar={ar} money={money} />
              <EntryTable entries={result.data.entries} ar={ar} money={money} />
            </>
          )}
          {nextCursor && (
            <Button variant="ghost" onClick={() => void search(true)}>
              {label('Load more', 'تحميل المزيد')}
            </Button>
          )}
        </Card>
      )}
    </div>
  );
}

function isBalanceResult(
  result: Result,
): result is { kind: 'custody' | 'receivables' | 'payables'; data: BalanceReport } {
  return result.kind === 'custody' || result.kind === 'receivables' || result.kind === 'payables';
}

type Money = (minor: string) => string;

function SummaryTable({
  accounts,
  ar,
  money,
}: {
  accounts: PartyStatement['accounts'];
  ar: boolean;
  money: Money;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="ws-table">
        <thead>
          <tr>
            <th>{ar ? 'الحساب' : 'Account'}</th>
            <th>{ar ? 'افتتاحي' : 'Opening'}</th>
            <th>{ar ? 'مدين' : 'Debit'}</th>
            <th>{ar ? 'دائن' : 'Credit'}</th>
            <th>{ar ? 'ختامي' : 'Closing'}</th>
          </tr>
        </thead>
        <tbody>
          {accounts.map((a) => (
            <tr key={a.accountId}>
              <td>{ar ? a.nameAr : a.nameEn}</td>
              <td>{money(a.openingMinor)}</td>
              <td>{money(a.periodDebitMinor)}</td>
              <td>{money(a.periodCreditMinor)}</td>
              <td>{money(a.closingMinor)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function EntryTable({
  entries,
  ar,
  money,
}: {
  entries: AccountStatement['entries'];
  ar: boolean;
  money: Money;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="ws-table">
        <thead>
          <tr>
            <th>{ar ? 'التاريخ' : 'Date'}</th>
            <th>{ar ? 'المعاملة' : 'Transaction'}</th>
            <th>{ar ? 'المصدر' : 'Source'}</th>
            <th>{ar ? 'الوصف' : 'Description'}</th>
            <th>{ar ? 'مدين' : 'Debit'}</th>
            <th>{ar ? 'دائن' : 'Credit'}</th>
            <th>{ar ? 'الرصيد' : 'Balance'}</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((e) => (
            <tr key={e.entryId}>
              <td>
                <bdi>{e.occurredAt}</bdi>
              </td>
              <td>
                <bdi>{e.transactionId}</bdi>
              </td>
              <td>{e.sourceType}</td>
              <td>{e.description}</td>
              <td>{money(e.debitMinor)}</td>
              <td>{money(e.creditMinor)}</td>
              <td>{money(e.runningBalanceMinor)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
