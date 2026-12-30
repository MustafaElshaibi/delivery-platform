import { createFileRoute, redirect, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { z } from '../../lib/zod';
import { ClaimCard } from '../../components/claims';
import { ListState, MarketSelect, useFinList } from '../../components/finance';
import { RefundNotices } from '../../components/refunds';
import { Card, SelectField } from '../../components/ui';
import { useT } from '../../i18n/i18n';
import { hasPermission } from '../../lib/permissions';
import { claimList, CLAIM_STATUSES } from '../../server/claims.functions';

/** Claims for wrong or missing items of delivered cash orders (T-PAYMENT-009). */
export const Route = createFileRoute('/_authed/finance/claims')({
  validateSearch: z.object({
    marketId: z.uuid().optional(),
    orderId: z.uuid().optional(),
    status: z.enum(CLAIM_STATUSES).optional(),
  }),
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'payments.read')) throw redirect({ to: '/' });
  },
  component: ClaimsPage,
});

function ClaimsPage() {
  const t = useT();
  const c = t.claims;
  const { marketId, orderId, status } = Route.useSearch();
  const { profile } = Route.useRouteContext();
  const navigate = useNavigate({ from: Route.fullPath });
  const listFn = useServerFn(claimList);
  const claims = useFinList(['claims', marketId, orderId, status], (cursor) =>
    listFn({
      data: {
        ...(cursor ? { cursor } : {}),
        ...(marketId ? { marketId } : {}),
        ...(orderId ? { orderId } : {}),
        ...(status ? { status } : {}),
      },
    }),
  );
  const setSearch = (next: Partial<ReturnType<typeof Route.useSearch>>) =>
    void navigate({ search: (now) => ({ ...now, ...next }) });

  return (
    <RefundNotices>
      <div className="space-y-5">
        <p className="max-w-3xl ws-body-sm text-text-muted">{c.intro}</p>
        <Card>
          <div className="mb-4 flex flex-wrap gap-3">
            <MarketSelect
              value={marketId}
              optional={t.finance.common.chooseMarket}
              onChange={(value) => setSearch({ marketId: value })}
            />
            <SelectField
              label={c.filterStatus}
              value={status ?? ''}
              onChange={(e) =>
                setSearch({
                  status: (e.target.value || undefined) as typeof status,
                })
              }
            >
              <option value="">{c.anyStatus}</option>
              {CLAIM_STATUSES.map((code) => (
                <option key={code} value={code}>
                  {c.status[code]}
                </option>
              ))}
            </SelectField>
          </div>
          <ul className="divide-y divide-border" data-testid="claims">
            {claims.items.map((claim) => (
              <ClaimCard key={claim.id} claim={claim} viewer={profile} />
            ))}
          </ul>
          <ListState list={claims} empty={c.none} />
        </Card>
      </div>
    </RefundNotices>
  );
}
