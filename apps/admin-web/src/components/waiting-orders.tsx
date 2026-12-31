import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useEffect, useState } from 'react';
import { useDescribeError, useT } from '../i18n/i18n';
import { orderRef } from '../lib/delivery-labels';
import { listWaitingOrders } from '../server/orders.functions';
import { Alert, Badge, Card, Loading } from './ui';

const REFRESH_MS = 10_000;

/**
 * Orders whose store has not answered, overdue reminders first, so staff can call (T-ORDER-016).
 * Read again every few seconds; the time left is counted from the API's seconds in between. The
 * phone column shows only to staff the API gives phones to (Operations and Support, D-121).
 */
export function WaitingOrders() {
  const t = useT();
  const describe = useDescribeError();
  const listFn = useServerFn(listWaitingOrders);
  const query = useQuery({
    queryKey: ['admin-waiting-orders'],
    queryFn: () => listFn(),
    refetchInterval: REFRESH_MS,
    staleTime: 0,
  });
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const elapsed = Math.max(0, Math.floor((now - query.dataUpdatedAt) / 1000));
  const data = query.data?.ok ? query.data.value : null;
  const rows = (data?.items ?? []).filter((o) => o.secondsToAccept - elapsed > 0);
  const words = t.orders.waiting;

  return (
    <Card title={words.title} data-testid="waiting-orders">
      <p className="mb-4 ws-body-sm text-text-muted">{words.intro}</p>
      {query.isPending && <Loading shape="table">{t.common.loading}</Loading>}
      {query.data && !query.data.ok && <Alert>{describe(query.data.error)}</Alert>}
      {data && rows.length === 0 && <p className="ws-body-sm text-text-muted">{words.none}</p>}
      {data && rows.length > 0 && (
        <div className="overflow-x-auto">
          <table className="ws-table">
            <thead>
              <tr>
                <th>{t.orders.ref}</th>
                <th>{t.orders.store}</th>
                <th>{words.timeLeft}</th>
                <th>{words.reminder}</th>
                {data.storePhoneVisible && <th>{words.phone}</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((o) => {
                const left = o.secondsToAccept - elapsed;
                return (
                  <tr key={o.id} data-testid={`waiting-order-${o.id}`}>
                    <td>
                      <Link
                        to="/orders/$orderId"
                        params={{ orderId: o.id }}
                        className="link ws-num"
                        dir="ltr"
                      >
                        {orderRef(o.orderNumber)}
                      </Link>
                    </td>
                    <td>
                      <bdi>{o.storeName}</bdi>
                    </td>
                    <td className="ws-num whitespace-nowrap">
                      <bdi dir="ltr">
                        {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}
                      </bdi>
                    </td>
                    <td>
                      <Badge tone={o.reminderDue ? 'bad' : 'plain'}>
                        {o.reminderDue ? words.overdue : words.notYet}
                      </Badge>
                    </td>
                    {data.storePhoneVisible && (
                      <td className="whitespace-nowrap">
                        {o.storePhone ? (
                          <a href={`tel:${o.storePhone}`} className="link" dir="ltr">
                            {o.storePhone}
                          </a>
                        ) : (
                          <span className="text-text-muted">{words.noPhone}</span>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {data?.truncated && <p className="mt-3 ws-body-sm text-text-muted">{words.truncated}</p>}
    </Card>
  );
}
