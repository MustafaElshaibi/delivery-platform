import type { components } from '@dp/api-client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { Alert, Button, Card, describeFailure, TextField } from '../../components/ui';
import { catalogKey, stockKey, useBranch } from '../../lib/branch';
import { useHydrated } from '../../lib/use-hydrated';
import { adjustStock, getCatalog, getStock } from '../../server/catalog.functions';

/**
 * Stock for TRACKED branches (D-010): on hand, reserved for open orders, and available. A count
 * sets the new on-hand quantity with a reason; it can never go below what is reserved.
 */
export const Route = createFileRoute('/_authed/stores/$storeId/stock')({ component: StockPage });

type StockRow = components['schemas']['StockDto'];

function StockPage() {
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
      <Card title="Stock">
        <p className="text-sm text-slate-600">
          This branch uses availability only: mark products sold out or available on the menu page.
          Quantity tracking is switched on by the platform team.
        </p>
      </Card>
    );
  }
  if (stock.isPending || catalog.isPending)
    return <p className="text-sm text-slate-500">Loading…</p>;
  if (stock.isError || catalog.isError) return <Alert>Could not load stock. Try again.</Alert>;
  if (!stock.data.ok) return <Alert>{describeFailure(stock.data.error)}</Alert>;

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
    names.get(r.variantId ? `${r.productId}:${r.variantId}` : r.productId) ?? 'Removed product';

  return (
    <Card title="Stock">
      {stock.data.value.length === 0 ? (
        <p className="text-sm text-slate-500">
          No products yet. Stock rows appear with each product.
        </p>
      ) : (
        <table className="w-full text-left text-sm">
          <thead className="text-slate-500">
            <tr>
              <th className="py-2">Product</th>
              <th>On hand</th>
              <th>Reserved</th>
              <th>Available</th>
              {can('inventory.manage') && <th>Stock count</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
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
      )}
    </Card>
  );
}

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
  const queryClient = useQueryClient();
  const adjustFn = useServerFn(adjustStock);
  const hydrated = useHydrated();
  const [count, setCount] = useState('');
  const [reason, setReason] = useState('');
  const onHand = /^\d{1,7}$/.test(count) ? Number(count) : NaN;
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
    <tr data-testid={`stock-${label}`}>
      <td className="py-2">{label}</td>
      <td data-testid="on-hand">{row.onHand}</td>
      <td>{row.reserved}</td>
      <td data-testid="available">{row.available}</td>
      {canAdjust && (
        <td className="py-2">
          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              adjust.mutate();
            }}
          >
            <TextField
              label="Counted"
              inputMode="numeric"
              value={count}
              onChange={(e) => setCount(e.target.value)}
            />
            <TextField
              label="Reason"
              value={reason}
              maxLength={300}
              onChange={(e) => setReason(e.target.value)}
            />
            <Button
              type="submit"
              disabled={
                !hydrated || adjust.isPending || Number.isNaN(onHand) || reason.trim().length < 3
              }
            >
              Save count
            </Button>
          </form>
          {adjust.data && !adjust.data.ok && (
            <div className="mt-2">
              <Alert>{describeFailure(adjust.data.error)}</Alert>
            </div>
          )}
        </td>
      )}
    </tr>
  );
}
