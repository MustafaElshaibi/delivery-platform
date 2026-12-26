import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useDescribeError, useLocale, useT } from '../i18n/i18n';
import { intlLocale } from '../i18n/locale';
import { orderRef } from '../lib/delivery-labels';
import { onStoreClock, windowText } from '../lib/later';
import { listLaterAttention } from '../server/orders.functions';
import { Alert, Badge, Card } from './ui';

const REFRESH_MS = 30_000;

/**
 * Open later orders that are going wrong, with what is wrong in words (D-108, D-116). Nothing is
 * shown while there are none. The phone column shows only to staff the API gives phones to
 * (D-121).
 */
export function LaterAttention() {
  const t = useT();
  const describe = useDescribeError();
  const locale = intlLocale(useLocale());
  const listFn = useServerFn(listLaterAttention);
  const query = useQuery({
    queryKey: ['admin-later-attention'],
    queryFn: () => listFn(),
    refetchInterval: REFRESH_MS,
    staleTime: 0,
  });
  const words = t.later.attention;
  if (!query.data) return null;
  if (!query.data.ok) return <Alert>{describe(query.data.error)}</Alert>;
  const data = query.data.value;
  if (data.items.length === 0) return null;

  return (
    <Card title={words.title} data-testid="later-attention">
      <p className="mb-4 ws-body-sm text-text-muted">{words.intro}</p>
      <div className="overflow-x-auto">
        <table className="ws-table">
          <thead>
            <tr>
              <th>{t.orders.ref}</th>
              <th>{t.orders.store}</th>
              <th>{t.later.deliveryWindow}</th>
              <th>{words.problem}</th>
              {data.storePhoneVisible && <th>{words.phone}</th>}
            </tr>
          </thead>
          <tbody>
            {data.items.map((o) => (
              <tr key={o.id} data-testid={`later-order-${o.id}`}>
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
                  <p className="whitespace-nowrap">
                    {windowText(t.later, o.deliveryWindow, locale)}
                  </p>
                  <p className="whitespace-nowrap text-text-muted">
                    {words.startBy} {onStoreClock(o.startBy, o.deliveryWindow, locale)}
                  </p>
                </td>
                <td>
                  <ul className="space-y-1">
                    {o.issues.map((issue) => (
                      <li key={issue} data-issue={issue}>
                        <Badge tone="bad">{words.issues[issue] ?? issue}</Badge>
                      </li>
                    ))}
                  </ul>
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
