import { useQuery } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { useT } from '../i18n/i18n';
import { debtNotice, signedMoney } from '../lib/settlements';
import { getStoreAccount } from '../server/settlements.functions';

/**
 * The store's debt against its limit (D-074): a notice when it matters and, with `details` and
 * for who may see statements, the amounts. Says nothing when there is nothing to say.
 */
export function StoreAccount({ merchantId, details }: { merchantId: string; details?: boolean }) {
  const t = useT();
  const fetchAccount = useServerFn(getStoreAccount);
  const query = useQuery({
    queryKey: ['store-account', merchantId],
    queryFn: () => fetchAccount({ data: { merchantId } }),
  });
  if (!query.data?.ok) return null;
  const view = query.data.value;
  const account = view.account;
  const notice = debtNotice(view);
  const money = (minor: string) => (
    <bdi dir="ltr">{signedMoney(minor, account!.exponent, account!.currency)}</bdi>
  );
  const amounts = details && account && (account.limitMinor !== null || account.debtMinor !== '0');
  if (!notice && !amounts) return null;
  return (
    <div className="space-y-2">
      {notice && (
        <div className="ws-banner ws-banner--warning" role="status" data-testid="debt-notice">
          <p className="ws-body-sm">
            {notice === 'over'
              ? t.settlements.debtOver
              : notice === 'warning'
                ? t.settlements.debtWarning
                : t.settlements.orderingLimited}
          </p>
        </div>
      )}
      {amounts && (
        <p className="ws-num flex flex-wrap gap-x-4 ws-body-sm" data-testid="debt-amounts">
          <span>
            {t.settlements.debt}: {money(account.debtMinor)}
          </span>
          {account.limitMinor !== null && (
            <span className="text-text-muted">
              {t.settlements.debtLimit}: {money(account.limitMinor)}
            </span>
          )}
        </p>
      )}
    </div>
  );
}
