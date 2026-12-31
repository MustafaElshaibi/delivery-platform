import type { components } from '@dp/api-client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { Alert, Button, Card, Loading, TextField } from '../../components/ui';
import { useDescribeError, useT } from '../../i18n/i18n';
import { catalogKey, stockKey, useBranch } from '../../lib/branch';
import { toAsciiDigits } from '../../lib/digits';
import { useHydrated } from '../../lib/use-hydrated';
import { adjustStock, getCatalog, getStock } from '../../server/catalog.functions';

/**
 * Stock for TRACKED branches (D-010): on hand, reserved for open orders, and available. A count
 * sets the new on-hand quantity with a reason; it can never go below what is reserved.
 */
export const Route = createFileRoute('/_authed/stores/$storeId/stock')({ component: StockPage });

type StockRow = components['schemas']['StockDto'];

function StockPage() {
  const t = useT();
  const describe = useDescribeError();
  const { storeId } = Route.useParams();
  const { store, can } = useBranch(storeId);
  const stockFn = useServerFn(getStock);
  const catalogFn = useServerFn(getCatalog);
  const tracked = store.data?.ok && store.data.value.inventoryMode === 'TRACKED';
  const stock = useQuery({
    queryKey: stockKey(storeId),
    queryFn: () => stockFn({ data: { storeId } }),
    enabled: Boolean(tracked),
  });
  const catalog = useQuery({
    queryKey: catalogKey(storeId),
    queryFn: () => catalogFn({ data: { storeId } }),
    enabled: Boolean(tracked),
  });

  if (!store.data?.ok) return null;
  if (!tracked) {
    return (
      <Card title={t.stock.title}>
        <p className="ws-body-sm text-text-muted">{t.stock.availabilityOnly}</p>
      </Card>
    );
  }
  if (stock.isPending || catalog.isPending)
    return <Loading shape="table">{t.common.loading}</Loading>;
  if (stock.isError || catalog.isError) return <Alert>{t.stock.loadFailed}</Alert>;
  if (!stock.data.ok) return <Alert>{describe(stock.data.error)}</Alert>;

  const names = new Map<string, string>();
  if (catalog.data.ok) {
    for (const c of catalog.data.value) {
      for (const p of c.products) {
        names.set(p.id, p.name);
        for (const v of p.variants) names.set(`${p.id}:${v.id}`, `${p.name} · ${v.name}`);
      }
    }
  }
  const label = (r: StockRow) =>
    names.get(r.variantId ? `${r.productId}:${r.variantId}` : r.productId) ??
    t.stock.removedProduct;

  return (
    <Card title={t.stock.title}>
      {stock.data.value.length === 0 ? (
        <p className="ws-body-sm text-text-muted">{t.stock.empty}</p>
      ) : (
        <div className="lg:overflow-x-auto">
          <table className="ws-table">
            <thead className="max-lg:sr-only">
              <tr>
                <th>{t.stock.product}</th>
                <th>{t.stock.onHand}</th>
                <th>{t.stock.reserved}</th>
                <th>{t.stock.available}</th>
                {can('inventory.manage') && <th>{t.stock.stockCount}</th>}
              </tr>
            </thead>
            <tbody className="max-lg:block">
              {stock.data.value.map((r) => (
                <StockLine
                  key={r.itemId}
                  storeId={storeId}
                  row={r}
                  label={label(r)}
                  canAdjust={can('inventory.manage')}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

/** The column's name inside the cell, where the table's head is not shown. */
const labelled =
  'ws-num max-lg:before:block max-lg:before:text-xs max-lg:before:font-normal max-lg:before:text-text-muted max-lg:before:content-[attr(data-label)]';

function StockLine({
  storeId,
  row,
  label,
  canAdjust,
}: {
  storeId: string;
  row: StockRow;
  label: string;
  canAdjust: boolean;
}) {
  const t = useT();
  const describe = useDescribeError();
  const queryClient = useQueryClient();
  const adjustFn = useServerFn(adjustStock);
  const hydrated = useHydrated();
  const [count, setCount] = useState('');
  const [reason, setReason] = useState('');
  const counted = toAsciiDigits(count.trim());
  const onHand = /^\d{1,7}$/.test(counted) ? Number(counted) : NaN;
  const adjust = useMutation({
    mutationFn: () => adjustFn({ data: { storeId, itemId: row.itemId, onHand, reason } }),
    onSuccess: async (r) => {
      if (r.ok) {
        setCount('');
        setReason('');
        await queryClient.invalidateQueries({ queryKey: stockKey(storeId) });
      }
    },
  });
  return (
    <tr
      data-testid={`stock-${label}`}
      className="max-lg:grid max-lg:grid-cols-3 max-lg:border-t max-lg:border-border max-lg:py-3 max-lg:[&>td]:border-0 max-lg:[&>td]:p-1"
    >
      <td className="font-medium max-lg:col-span-3">{label}</td>
      <td className={labelled} data-label={t.stock.onHand} data-testid="on-hand">
        {row.onHand}
      </td>
      <td className={labelled} data-label={t.stock.reserved}>
        {row.reserved}
      </td>
      <td
        className={`${labelled} font-semibold`}
        data-label={t.stock.available}
        data-testid="available"
      >
        {row.available}
      </td>
      {canAdjust && (
        <td className="max-lg:col-span-3">
          <form
            className="flex flex-wrap items-end sm:flex-nowrap gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              adjust.mutate();
            }}
          >
            <TextField
              label={t.stock.counted}
              inputMode="numeric"
              dir="ltr"
              value={count}
              onChange={(e) => setCount(e.target.value)}
            />
            <TextField
              label={t.stock.reason}
              value={reason}
              maxLength={300}
              onChange={(e) => setReason(e.target.value)}
            />
            <Button
              variant="ghost"
              type="submit"
              disabled={
                !hydrated || adjust.isPending || Number.isNaN(onHand) || reason.trim().length < 3
              }
            >
              {t.stock.saveCount}
            </Button>
          </form>
          {adjust.data && !adjust.data.ok && (
            <div className="mt-2">
              <Alert>{describe(adjust.data.error)}</Alert>
            </div>
          )}
        </td>
      )}
    </tr>
  );
}
