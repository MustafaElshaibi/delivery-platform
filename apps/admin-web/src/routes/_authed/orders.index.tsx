import type { components } from '@dp/api-client';
import { useInfiniteQuery } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useKeptState } from '../../components/kept-state';
import { LateOrders } from '../../components/late-orders';
import { LaterAttention } from '../../components/later-attention';
import {
  Alert,
  Button,
  Card,
  CheckField,
  Loading,
  StatusTag,
  TextField,
} from '../../components/ui';
import { WaitingOrders } from '../../components/waiting-orders';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { intlLocale } from '../../i18n/locale';
import { arrivalText } from '../../lib/arrival';
import { orderRef } from '../../lib/delivery-labels';
import { formatMinor } from '../../lib/money';
import { windowText } from '../../lib/later';
import { hasPermission } from '../../lib/permissions';
import { listOrders, ORDER_STATUSES } from '../../server/orders.functions';

/**
 * The order monitor (T-WEB-003): newest first, by status, or found by reference or customer
 * phone. The list carries no customer contact; the detail page does and is audited (D-023).
 */
export const Route = createFileRoute('/_authed/orders/')({
  // Navigation UX only: the API refuses every call without orders.read.
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'orders.read')) throw redirect({ to: '/' });
  },
  component: OrdersPage,
});

type Row = components['schemas']['StaffOrderRowDto'];
type Status = (typeof ORDER_STATUSES)[number];

/** Read again while the page is in sight, like the waiting orders above the list. */
const REFRESH_MS = 30_000;

function OrdersPage() {
  const t = useT();
  const describe = useDescribeError();
  const locale = useLocale();
  const listFn = useServerFn(listOrders);
  const [q, setQ] = useKeptState('search', '');
  const [draft, setDraft] = useKeptState('draft', q);
  const [status, setStatus] = useKeptState<Status | ''>('status', '');
  const [later, setLater] = useKeptState('later', false);
  const orders = useInfiniteQuery({
    queryKey: ['admin-orders', status, q, later],
    queryFn: ({ pageParam }) =>
      listFn({
        data: {
          ...(status ? { status } : {}),
          ...(q ? { q } : {}),
          ...(later ? { later } : {}),
          ...(pageParam ? { cursor: pageParam } : {}),
        },
      }),
    initialPageParam: '' as string,
    getNextPageParam: (last) => (last.ok ? (last.value.nextCursor ?? undefined) : undefined),
    staleTime: 0,
    // Only the first page: a long list someone is reading is left alone.
    refetchInterval: (query) => ((query.state.data?.pages.length ?? 0) <= 1 ? REFRESH_MS : false),
  });
  const failed = orders.data?.pages.find((p) => !p.ok);
  const rows: Row[] = (orders.data?.pages ?? []).flatMap((p) => (p.ok ? p.value.items : []));
  const placed = (iso: string | null) =>
    iso
      ? new Intl.DateTimeFormat(intlLocale(locale), {
          dateStyle: 'short',
          timeStyle: 'short',
        }).format(new Date(iso))
      : '—';

  return (
    <div className="space-y-6">
      <h1 className="ws-title-lg">{t.orders.title}</h1>
      <WaitingOrders />
      <LateOrders />
      <LaterAttention />
      <Card>
        <p className="mb-4 ws-body-sm text-text-muted">{t.orders.intro}</p>
        <form
          className="flex flex-wrap items-end gap-3"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            setQ(draft.trim());
          }}
        >
          <div className="min-w-64 flex-1">
            <TextField
              label={t.orders.search}
              value={draft}
              dir="ltr"
              onChange={(e) => setDraft(e.target.value)}
            />
          </div>
          <label className="ws-field">
            <span className="ws-field__label">{t.orders.statusFilter}</span>
            <select
              className="ws-input"
              value={status}
              onChange={(e) => setStatus(e.target.value as Status | '')}
              data-testid="orders-status"
            >
              <option value="">{t.orders.allStatuses}</option>
              {ORDER_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {t.orders.status[s] ?? s}
                </option>
              ))}
            </select>
          </label>
          <CheckField
            label={t.later.onlyLater}
            checked={later}
            onChange={(e) => setLater(e.target.checked)}
            data-testid="orders-later"
          />
          <Button type="submit">{t.orders.find}</Button>
          {q && (
            <Button
              variant="ghost"
              onClick={() => {
                setDraft('');
                setQ('');
              }}
            >
              {t.orders.clear}
            </Button>
          )}
        </form>
      </Card>
      <Card>
        {orders.isPending && <Loading shape="table">{t.common.loading}</Loading>}
        {failed && !failed.ok && <Alert>{describe(failed.error)}</Alert>}
        {orders.data && !failed && rows.length === 0 && (
          <p className="ws-body-sm text-text-muted" data-testid="no-orders">
            {t.orders.none}
          </p>
        )}
        {rows.length > 0 && (
          <div className="overflow-x-auto">
            <table className="ws-table" data-testid="orders">
              <thead>
                <tr>
                  <th>{t.orders.ref}</th>
                  <th>{t.orders.store}</th>
                  <th>{t.orders.statusFilter}</th>
                  <th>{t.orders.delivery}</th>
                  <th className="ws-end">{t.orders.total}</th>
                  <th>{t.orders.placed}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((o) => (
                  <tr key={o.id} data-testid={`order-${o.id}`}>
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
                    <td data-status={o.status}>
                      <StatusTag status={o.status}>
                        {t.orders.status[o.status] ?? o.status}
                      </StatusTag>
                      {o.arrival?.isLate && (
                        <p className="ws-body-sm font-semibold text-danger" data-testid="late">
                          {arrivalText(t.orders.arrival, o.arrival, undefined, intlLocale(locale))}
                        </p>
                      )}
                      {o.deliveryWindow && (
                        <p className="ws-body-sm whitespace-nowrap" data-testid="delivery-window">
                          <span className="font-semibold">{t.later.badge}</span>
                          {' · '}
                          {windowText(t.later, o.deliveryWindow, intlLocale(locale))}
                        </p>
                      )}
                    </td>
                    <td className="text-text-muted">
                      {o.deliveryStatus
                        ? (t.orders.deliveryStatus[o.deliveryStatus] ?? o.deliveryStatus)
                        : t.orders.noDelivery}
                    </td>
                    <td className="ws-end whitespace-nowrap">
                      <bdi dir="ltr">
                        {formatMinor(o.payableMinor, o.currencyExponent)} {o.currency}
                      </bdi>
                    </td>
                    <td className="text-text-muted">{placed(o.placedAt as string | null)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {orders.hasNextPage && (
          <div className="mt-4">
            <Button
              variant="ghost"
              disabled={orders.isFetchingNextPage}
              onClick={() => void orders.fetchNextPage()}
            >
              {t.orders.more}
            </Button>
          </div>
        )}
      </Card>
    </div>
  );
}
