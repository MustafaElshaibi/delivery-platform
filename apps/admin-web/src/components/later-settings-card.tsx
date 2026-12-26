import { useQuery } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { useDescribeError, useT } from '../i18n/i18n';
import { getStoreLaterOrders } from '../server/merchants.functions';
import { Alert, Button, Card, Loading } from './ui';

/** A branch's settings for orders for a later time, read only (the store owns them, D-102). */
export function LaterSettingsCard({
  storeId,
  storeName,
  onClose,
}: {
  storeId: string;
  storeName: string;
  onClose: () => void;
}) {
  const t = useT();
  const describe = useDescribeError();
  const getFn = useServerFn(getStoreLaterOrders);
  const query = useQuery({
    queryKey: ['admin-store-later', storeId],
    queryFn: () => getFn({ data: { storeId } }),
    staleTime: 0,
  });
  const words = t.later.store;
  const s = query.data?.ok ? query.data.value : null;
  return (
    <Card title={words.title(storeName)} data-testid="store-later-orders">
      {query.isPending && <Loading>{t.common.loading}</Loading>}
      {query.data && !query.data.ok && <Alert>{describe(query.data.error)}</Alert>}
      {s && (
        <dl className="grid grid-cols-2 gap-2 ws-body-sm">
          <dt className="text-text-muted">{words.state}</dt>
          <dd data-reason={s.unavailableReason ?? 'OFFERED'}>
            {s.unavailableReason
              ? (words.unavailable[s.unavailableReason] ?? s.unavailableReason)
              : words.offered}
          </dd>
          <dt className="text-text-muted">{words.enabled}</dt>
          <dd>{s.enabled ? words.on : words.off}</dd>
          <dt className="text-text-muted">{words.notice}</dt>
          <dd>
            {s.minNoticeMinutes === null
              ? words.marketValue(words.minutes(s.market.minNoticeMinutes))
              : words.minutes(s.minNoticeMinutes)}
          </dd>
          <dt className="text-text-muted">{words.perWindow}</dt>
          <dd>
            {s.ordersPerWindow === null
              ? words.marketValue(String(s.market.ordersPerWindow))
              : s.ordersPerWindow}
          </dd>
        </dl>
      )}
      <p className="mt-3 ws-body-sm text-text-muted">{words.readOnly}</p>
      <Button size="sm" variant="ghost" onClick={onClose}>
        {words.close}
      </Button>
    </Card>
  );
}
