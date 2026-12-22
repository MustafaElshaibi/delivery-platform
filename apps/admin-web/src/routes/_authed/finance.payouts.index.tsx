import { createFileRoute, Link, redirect, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { z } from '../../lib/zod';
import {
  Card,
  PartyRef,
  ListState,
  MarketSelect,
  Money,
  StatusBadge,
  useFinList,
} from '../../components/finance';
import { useT } from '../../i18n/i18n';
import { hasPermission } from '../../lib/permissions';
import { finPayouts } from '../../server/finance.functions';

const STATUSES = [
  'PREPARED',
  'APPROVED',
  'PROCESSING',
  'UNKNOWN',
  'SUCCEEDED',
  'FAILED',
  'REJECTED',
  'EXPIRED',
  'CANCELLED',
  'RETURNED',
] as const;

export const Route = createFileRoute('/_authed/finance/payouts/')({
  validateSearch: z.object({
    marketId: z.uuid().optional(),
    status: z.enum(STATUSES).optional(),
  }),
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'settlements.read')) throw redirect({ to: '/' });
  },
  component: PayoutsPage,
});

function PayoutsPage() {
  const t = useT();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const fetchFn = useServerFn(finPayouts);
  const list = useFinList(['payouts', search], (cursor) =>
    fetchFn({
      data: {
        ...(search.marketId ? { marketId: search.marketId } : {}),
        ...(search.status ? { status: search.status } : {}),
        ...(cursor ? { cursor } : {}),
      },
    }),
  );
  return (
    <div className="space-y-5">
      <Card title={t.finance.payouts.title}>
        <div className="grid gap-3 sm:grid-cols-2">
          <MarketSelect
            value={search.marketId}
            optional={t.finance.payouts.allMarkets}
            onChange={(id) => void navigate({ search: { ...search, marketId: id } })}
          />
          <label className="block text-sm">
            <span className="mb-1 block font-medium">{t.finance.common.status}</span>
            <select
              value={search.status ?? ''}
              onChange={(e) =>
                void navigate({
                  search: {
                    ...search,
                    status: (e.target.value || undefined) as (typeof STATUSES)[number],
                  },
                })
              }
              className="w-full rounded-md border border-slate-300 px-3 py-2"
            >
              <option value="">{t.finance.common.allStatuses}</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {t.finance.payoutStatus[s]}
                </option>
              ))}
            </select>
          </label>
        </div>
      </Card>
      <Card>
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-testid="payouts-table">
            <thead className="text-slate-500">
              <tr>
                <th className="py-2 text-start font-medium">{t.finance.common.party}</th>
                <th className="py-2 text-start font-medium">{t.finance.common.method}</th>
                <th className="py-2 text-start font-medium">
                  {t.finance.payouts.maskedDestination}
                </th>
                <th className="py-2 text-start font-medium">{t.finance.common.status}</th>
                <th className="py-2 text-end font-medium">{t.finance.payouts.amount}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {list.items.map((p) => (
                <tr key={p.id} data-testid={`payout-${p.id}`}>
                  <td className="py-2">
                    <PartyRef id={p.partyId} name={p.partyName} />
                  </td>
                  <td className="py-2">{t.finance.method[p.method] ?? p.method}</td>
                  <td className="py-2">
                    <bdi dir="ltr">{p.maskedDestination}</bdi>
                  </td>
                  <td className="py-2">
                    <Link
                      to="/finance/payouts/$payoutId"
                      params={{ payoutId: p.id }}
                      className="underline"
                    >
                      <StatusBadge
                        status={p.status}
                        label={t.finance.payoutStatus[p.status] ?? p.status}
                      />
                    </Link>
                  </td>
                  <td className="py-2 text-end">
                    <Money minor={p.amountMinor} currency={p.currency} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <ListState list={list} empty={t.finance.payouts.empty} />
      </Card>
    </div>
  );
}
