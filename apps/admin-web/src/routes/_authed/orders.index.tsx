import type { components } from '@dp/api-client';
import { useInfiniteQuery } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { Alert, Button, Card, TextField } from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { intlLocale } from '../../i18n/locale';
import { shortRef } from '../../lib/delivery-labels';
import { formatMinor } from '../../lib/money';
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

function OrdersPage() {
  const t = useT();
  const describe = useDescribeError();
  const locale = useLocale();
  const listFn = useServerFn(listOrders);
  const [draft, setDraft] = useState('');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<Status | ''>('');
  const orders = useInfiniteQuery({
    queryKey: ['admin-orders', status, q],
    queryFn: ({ pageParam }) =>
      listFn({
        data: {
          ...(status ? { status } : {}),
          ...(q ? { q } : {}),
          ...(pageParam ? { cursor: pageParam } : {}),
        },
      }),
    initialPageParam: '' as string,
    getNextPageParam: (last) => (last.ok ? (last.value.nextCursor ?? undefined) : undefined),
    staleTime: 0,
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
      <h1 className="text-2xl font-semibold">{t.orders.title}</h1>
      <Card>
        <p className="mb-4 text-sm text-slate-500">{t.orders.intro}</p>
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
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-slate-700">{t.orders.statusFilter}</span>
            <select
              className="rounded-md border border-slate-300 px-3 py-2"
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
        {orders.isPending && <p className="text-sm text-slate-500">{t.common.loading}</p>}
        {failed && !failed.ok && <Alert>{describe(failed.error)}</Alert>}
        {!orders.isPending && !failed && rows.length === 0 && (
          <p className="text-sm text-slate-500" data-testid="no-orders">
            {t.orders.none}
          </p>
        )}
        {rows.length > 0 && (
          <table className="w-full text-sm" data-testid="orders">
            <thead className="text-start text-slate-500">
              <tr>
                <th className="py-2 text-start font-medium">{t.orders.ref}</th>
                <th className="py-2 text-start font-medium">{t.orders.store}</th>
                <th className="py-2 text-start font-medium">{t.orders.statusFilter}</th>
                <th className="py-2 text-start font-medium">{t.orders.delivery}</th>
                <th className="py-2 text-start font-medium">{t.orders.total}</th>
                <th className="py-2 text-start font-medium">{t.orders.placed}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((o) => (
                <tr key={o.id} data-testid={`order-${o.id}`}>
                  <td className="py-2">
                    <Link
                      to="/orders/$orderId"
                      params={{ orderId: o.id }}
                      className="font-mono font-semibold text-slate-900 underline"
                      dir="ltr"
                    >
                      {shortRef(o.id)}
                    </Link>
                  </td>
                  <td className="py-2">
                    <bdi>{o.storeName}</bdi>
                  </td>
                  <td className="py-2" data-status={o.status}>
                    {t.orders.status[o.status] ?? o.status}
                  </td>
                  <td className="py-2 text-slate-600">
                    {o.deliveryStatus
                      ? (t.orders.deliveryStatus[o.deliveryStatus] ?? o.deliveryStatus)
                      : t.orders.noDelivery}
                  </td>
                  <td className="py-2" dir="ltr">
                    {formatMinor(o.payableMinor, o.currencyExponent)} {o.currency}
                  </td>
                  <td className="py-2 text-slate-600">{placed(o.placedAt as string | null)}</td>
                </tr>
              ))}
            </tbody>
          </table>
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
