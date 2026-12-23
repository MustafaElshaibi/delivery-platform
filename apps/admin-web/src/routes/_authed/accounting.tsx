import { createFileRoute, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { Alert, Button, Card, TextField } from '../../components/ui';
import { useLocale, useT } from '../../i18n/i18n';
import { useCurrencyExponents } from '../../components/finance';
import { moneyText } from '../../lib/finance';
import { hasPermission } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import { accountingTrialBalance, type TrialBalance } from '../../server/accounting.functions';

export const Route = createFileRoute('/_authed/accounting')({
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'accounting.read')) throw redirect({ to: '/' });
  },
  component: AccountingPage,
});

function AccountingPage() {
  const digits = useCurrencyExponents();
  const t = useT();
  const hydrated = useHydrated();
  const [busy, setBusy] = useState(false);
  const ar = useLocale() === 'ar';
  const label = (en: string, arabic: string) => (ar ? arabic : en);
  const report = useServerFn(accountingTrialBalance);
  const [marketId, setMarketId] = useState('');
  const [currency, setCurrency] = useState('YER');
  const [from, setFrom] = useState(new Date(Date.now() - 86400000).toISOString().slice(0, 10));
  const [to, setTo] = useState(new Date().toISOString().slice(0, 10));
  const [balance, setBalance] = useState<TrialBalance | null>(null);
  const [error, setError] = useState('');
  const search = async () => {
    setError('');
    setBalance(null);
    setBusy(true);
    try {
      const result = await report({
        data: { marketId, currency, asOf: new Date(`${to}T23:59:59.999Z`).toISOString() },
      });
      if (result.ok) setBalance(result.value);
      else setError(result.error.message);
    } catch {
      // The call itself failed (network, BFF error, refused input): say so instead of nothing.
      setError(t.common.unexpected('REQUEST_FAILED'));
    } finally {
      setBusy(false);
    }
  };
  const download = () => {
    const params = new URLSearchParams({
      marketId,
      currency,
      from: new Date(`${from}T00:00:00Z`).toISOString(),
      to: new Date(new Date(`${to}T00:00:00Z`).getTime() + 86_400_000).toISOString(),
    });
    window.location.href = `/api/accounting/csv?${params}`;
  };
  return (
    <div dir={ar ? 'rtl' : 'ltr'} className="space-y-5">
      <h1 className="ws-title-lg">{label('Accounting reports', 'التقارير المحاسبية')}</h1>
      <p className="ws-body-sm ws-muted">
        {label(
          'Development reports for accounting review; not a compliance claim.',
          'تقارير تطويرية للمراجعة المحاسبية؛ ليست إقراراً بالامتثال.',
        )}
      </p>
      <Card title={label('Report scope', 'نطاق التقرير')}>
        {/* Disabled until React has hydrated: earlier input and clicks would be lost. */}
        <fieldset disabled={!hydrated} className="grid gap-3 sm:grid-cols-2">
          <TextField
            label={label('Market ID', 'معرف السوق')}
            value={marketId}
            onChange={(e) => setMarketId(e.target.value)}
          />
          <TextField
            label={label('Currency', 'العملة')}
            value={currency}
            onChange={(e) => setCurrency(e.target.value.toUpperCase())}
          />
          <TextField
            label={label('From', 'من')}
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
          <TextField
            label={label('To', 'إلى')}
            type="date"
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
          <div className="flex flex-wrap gap-2 sm:col-span-2">
            <Button onClick={search} disabled={busy}>
              {label('Run trial balance', 'عرض ميزان المراجعة')}
            </Button>
            <Button variant="ghost" onClick={download}>
              {label('Download general ledger CSV', 'تنزيل دفتر الأستاذ CSV')}
            </Button>
          </div>
        </fieldset>
      </Card>
      {error && <Alert>{error}</Alert>}
      {balance && (
        <Card title={label('Trial balance', 'ميزان المراجعة')}>
          <p>
            {label('Balanced', 'متوازن')}:{' '}
            {balance.balanced ? label('Yes', 'نعم') : label('No', 'لا')}
          </p>
          <p>
            {label('Debit total', 'إجمالي المدين')}:{' '}
            <bdi dir="ltr">
              {moneyText(balance.totalDebitMinor, balance.currency, digits.get(balance.currency))}
            </bdi>
          </p>
          <p>
            {label('Credit total', 'إجمالي الدائن')}:{' '}
            <bdi dir="ltr">
              {moneyText(balance.totalCreditMinor, balance.currency, digits.get(balance.currency))}
            </bdi>
          </p>
          <div className="overflow-x-auto">
            <table className="ws-table">
              <thead>
                <tr>
                  <th>{label('Account', 'الحساب')}</th>
                  <th>{label('Debit', 'مدين')}</th>
                  <th>{label('Credit', 'دائن')}</th>
                  <th>{label('Balance', 'الرصيد')}</th>
                </tr>
              </thead>
              <tbody>
                {balance.accounts.map((account) => (
                  <tr key={`${account.code}:${account.ownerId ?? ''}`}>
                    <td>
                      {ar ? account.nameAr : account.nameEn} ({account.code})
                    </td>
                    <td>
                      <bdi dir="ltr">
                        {moneyText(
                          account.debitMinor,
                          balance.currency,
                          digits.get(balance.currency),
                        )}
                      </bdi>
                    </td>
                    <td>
                      <bdi dir="ltr">
                        {moneyText(
                          account.creditMinor,
                          balance.currency,
                          digits.get(balance.currency),
                        )}
                      </bdi>
                    </td>
                    <td>
                      <bdi dir="ltr">
                        {moneyText(
                          account.balanceMinor,
                          balance.currency,
                          digits.get(balance.currency),
                        )}
                      </bdi>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}
