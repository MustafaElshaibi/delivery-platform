import { useQuery } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { useDescribeError, useT } from '../i18n/i18n';
import { getStoreAccount } from '../server/merchants.functions';
import { Money } from './finance';
import { Alert, Card } from './ui';

/** The merchant's debt, its limit, where the limit comes from and what it does (D-074). */
export function StoreAccountCard({ merchantId }: { merchantId: string }) {
  const t = useT();
  const describe = useDescribeError();
  const fetchAccount = useServerFn(getStoreAccount);
  const query = useQuery({
    queryKey: ['admin-merchant-account', merchantId],
    queryFn: () => fetchAccount({ data: { merchantId } }),
  });
  if (!query.data) return null;
  if (!query.data.ok) return <Alert>{describe(query.data.error)}</Alert>;
  const a = query.data.account;
  const money = (minor: string) => (
    <Money minor={minor} currency={a.currency} exponent={a.exponent} />
  );
  return (
    <Card title={t.merchant.debtTitle}>
      <dl className="grid grid-cols-2 gap-4 ws-body-sm sm:grid-cols-4" data-testid="store-account">
        <div>
          <dt className="ws-caption text-text-muted">{t.merchant.debt}</dt>
          <dd data-testid="store-debt">{money(a.debtMinor)}</dd>
        </div>
        {a.limitMinor !== null && (
          <div>
            <dt className="ws-caption text-text-muted">{t.merchant.debtLimit}</dt>
            <dd data-testid="store-debt-limit">
              {money(a.limitMinor)}
              {a.limitScope && (
                <span className="block ws-caption text-text-muted">
                  {t.merchant.debtSource[a.limitScope] ?? a.limitScope}
                </span>
              )}
            </dd>
          </div>
        )}
      </dl>
      {a.limitMinor === null ? (
        <p className="mt-3 ws-body-sm text-text-muted">{t.merchant.debtNoLimit}</p>
      ) : (
        <p
          className={`mt-3 ws-body-sm ${a.state === 'OK' ? '' : 'font-medium text-warning'}`}
          data-testid="store-debt-state"
        >
          {/* Without its own couriers nothing is limited, so the state does not say it is. */}
          {a.state === 'OVER' && !a.usesOwnCouriers
            ? t.merchant.debtAtLimit
            : (t.merchant.debtState[a.state] ?? a.state)}
        </p>
      )}
      {!a.usesOwnCouriers && (
        <p className="ws-caption text-text-muted">{t.merchant.debtNoOwnCouriers}</p>
      )}
      <p className="ws-caption text-text-muted">{t.merchant.debtInProgress}</p>
    </Card>
  );
}
