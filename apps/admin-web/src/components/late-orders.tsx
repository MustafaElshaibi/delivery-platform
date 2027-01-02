import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useDescribeError, useT } from '../i18n/i18n';
import { orderRef } from '../lib/delivery-labels';
import { listLateOrders } from '../server/orders.functions';
import { Alert, Badge, Card, StatusTag } from './ui';

const REFRESH_MS = 10_000;

/**
 * Open orders past the arrival time their customer was shown, the most late first (D-175).
 * Nothing is shown while there are none. The phone column shows only to staff the API gives
 * phones to (D-121).
 */
export function LateOrders() {
  const t = useT();
  const describe = useDescribeError();
  const listFn = useServerFn(listLateOrders);
  const query = useQuery({
    queryKey: ['admin-late-orders'],
    queryFn: () => listFn(),
    refetchInterval: REFRESH_MS,
    staleTime: 0,
  });
  const words = t.orders.lateList;
  if (!query.data) return null;
  if (!query.data.ok) return <Alert>{describe(query.data.error)}</Alert>;
  const data = query.data.value;
  if (data.items.length === 0) return null;

  return (
    <Card title={words.title} data-testid="late-orders">
      <p className="mb-4 ws-body-sm text-text-muted">{words.intro}</p>
      <div className="overflow-x-auto">
        <table className="ws-table">
          <thead>
            <tr>
              <th>{t.orders.ref}</th>
              <th>{t.orders.store}</th>
              <th>{t.orders.statusFilter}</th>
              <th>{words.courier}</th>
              <th>{words.minutes}</th>
              {data.storePhoneVisible && <th>{words.phone}</th>}
            </tr>
          </thead>
          <tbody>
            {data.items.map((o) => (
              <tr key={o.id} data-testid={`late-order-${o.id}`}>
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
                <td>
                  <StatusTag status={o.status}>{t.orders.status[o.status] ?? o.status}</StatusTag>
                </td>
                <td>
                  {o.courierName ? (
                    <p>
                      <bdi>{o.courierName}</bdi>
                    </p>
                  ) : (
                    <p className="text-text-muted">{words.noCourier}</p>
                  )}
                  {o.deliveryStatus && (
                    <p className="ws-body-sm text-text-muted">
                      {t.orders.deliveryStatus[o.deliveryStatus] ?? o.deliveryStatus}
                    </p>
                  )}
                </td>
                <td>
                  <Badge tone="bad">
                    <span className="ws-num">{o.minutesLate}</span>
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
            ))}
          </tbody>
        </table>
      </div>
      {data.truncated && <p className="mt-3 ws-body-sm text-text-muted">{words.truncated}</p>}
    </Card>
  );
}
