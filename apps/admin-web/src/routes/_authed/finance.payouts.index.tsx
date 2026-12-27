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
import { PartyField } from '../../components/choices';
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
    partyId: z.uuid().optional(),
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
        ...(search.partyId ? { partyId: search.partyId } : {}),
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
            onChange={(id) => void navigate({ search: (now) => ({ ...now, marketId: id }) })}
          />
          <label className="ws-field">
            <span className="ws-field__label">{t.finance.common.status}</span>
            <select
              value={search.status ?? ''}
              onChange={(e) =>
                void navigate({
                  search: (now) => ({
                    ...now,
                    status: (e.target.value || undefined) as (typeof STATUSES)[number],
                  }),
                })
              }
              className="ws-input"
            >
              <option value="">{t.finance.common.allStatuses}</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {t.finance.payoutStatus[s]}
                </option>
              ))}
            </select>
          </label>
          <PartyField
            marketId={search.marketId}
            empty={t.choices.all}
            data-testid="payout-filter"
            value={search.partyId}
            onChange={(id) => void navigate({ search: (now) => ({ ...now, partyId: id }) })}
          />
        </div>
      </Card>
      <Card>
        <div className="overflow-x-auto">
          <table className="ws-table" data-testid="payouts-table">
            <thead>
              <tr>
                <th>{t.finance.common.party}</th>
                <th>{t.finance.common.method}</th>
                <th>{t.finance.payouts.maskedDestination}</th>
                <th>{t.finance.common.status}</th>
                <th className="ws-end">{t.finance.payouts.amount}</th>
              </tr>
            </thead>
            <tbody>
              {list.items.map((p) => (
                <tr key={p.id} data-testid={`payout-${p.id}`}>
                  <td>
                    <PartyRef id={p.partyId} name={p.partyName} />
                  </td>
                  <td>{t.finance.method[p.method] ?? p.method}</td>
                  <td>
                    <bdi dir="ltr">{p.maskedDestination}</bdi>
                  </td>
                  <td>
                    <Link
                      to="/finance/payouts/$payoutId"
                      params={{ payoutId: p.id }}
                      className="link"
                    >
                      <StatusBadge
                        status={p.status}
                        label={t.finance.payoutStatus[p.status] ?? p.status}
                      />
                    </Link>
                  </td>
                  <td className="ws-end whitespace-nowrap">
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
