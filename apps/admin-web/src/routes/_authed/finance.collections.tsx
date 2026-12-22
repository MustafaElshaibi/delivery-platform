import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link, redirect, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { z } from '../../lib/zod';
import {
  ActionButton,
  Actor,
  Card,
  FIN,
  ListState,
  Money,
  StatusBadge,
  useFinList,
} from '../../components/finance';
import { useT } from '../../i18n/i18n';
import { moneyText } from '../../lib/finance';
import { hasPermission } from '../../lib/permissions';
import { finCollections, finStatement, type Collection } from '../../server/finance.functions';

const STATUSES = ['RECORDED', 'CONFIRMED', 'REJECTED'] as const;

export const Route = createFileRoute('/_authed/finance/collections')({
  validateSearch: z.object({
    statementId: z.uuid().optional(),
    status: z.enum(STATUSES).optional(),
  }),
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'settlements.read')) throw redirect({ to: '/' });
  },
  component: CollectionsPage,
});

function CollectionsPage() {
  const t = useT();
  const search = Route.useSearch();
  const { profile } = Route.useRouteContext();
  const navigate = useNavigate({ from: Route.fullPath });
  const fetchFn = useServerFn(finCollections);
  const list = useFinList(['collections', search], (cursor) =>
    fetchFn({ data: { ...search, ...(cursor ? { cursor } : {}) } }),
  );
  return (
    <div className="space-y-5">
      <Card title={t.finance.collections.title}>
        <label className="block max-w-xs text-sm">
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
                {t.finance.collectionStatus[s]}
              </option>
            ))}
          </select>
        </label>
      </Card>
      <Card>
        <table className="w-full text-sm" data-testid="collections-table">
          <thead className="text-slate-500">
            <tr>
              <th className="py-2 text-start font-medium">{t.finance.collections.statementId}</th>
              <th className="py-2 text-end font-medium">{t.finance.common.amount}</th>
              <th className="py-2 text-start font-medium">{t.finance.collections.channel}</th>
              <th className="py-2 text-start font-medium">{t.finance.common.status}</th>
              <th className="py-2 text-start font-medium">{t.finance.collections.recordedBy}</th>
              <th className="py-2 text-start font-medium">{t.finance.statements.actions}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {list.items.map((c) => (
              <CollectionRow
                key={c.id}
                c={c}
                viewerId={profile.id}
                canAct={hasPermission(profile, 'payouts.execute')}
              />
            ))}
          </tbody>
        </table>
        <ListState list={list} empty={t.finance.collections.empty} />
      </Card>
    </div>
  );
}

function CollectionRow({
  c,
  viewerId,
  canAct,
}: {
  c: Collection;
  viewerId: string;
  canAct: boolean;
}) {
  const t = useT();
  // A collection carries no currency: it comes with its statement.
  const fetchStatement = useServerFn(finStatement);
  const statement = useQuery({
    queryKey: [FIN, 'statement', c.statementId],
    queryFn: () => fetchStatement({ data: { statementId: c.statementId } }),
  });
  const s = statement.data?.ok ? statement.data.value : null;
  return (
    <tr className="align-top" data-testid={`collection-${c.id}`}>
      <td className="py-2">
        <Link
          to="/finance/statements/$statementId"
          params={{ statementId: c.statementId }}
          className="underline"
        >
          <bdi dir="ltr" className="font-mono text-xs">
            {c.statementId.slice(0, 8)}
          </bdi>
        </Link>
      </td>
      <td className="py-2 text-end">
        {s ? (
          <Money minor={c.amountMinor} currency={s.currency} exponent={s.exponent} />
        ) : (
          moneyText(c.amountMinor, '', null)
        )}
      </td>
      <td className="py-2">
        {c.channel} · <bdi dir="ltr">{c.externalReference}</bdi>
      </td>
      <td className="py-2">
        <StatusBadge status={c.status} label={t.finance.collectionStatus[c.status] ?? c.status} />
      </td>
      <td className="py-2">
        <Actor id={c.recordedBy} viewerId={viewerId} />
      </td>
      <td className="py-2">
        {canAct && c.status === 'RECORDED' && (
          <div className="flex flex-wrap gap-2">
            <ActionButton
              spec={{
                action: 'collection.confirm',
                permission: 'payouts.execute',
                kind: 'plain',
                firstActor: 'recordedBy',
              }}
              target={{ id: c.id, firstActorId: c.recordedBy }}
              viewerId={viewerId}
            />
            <ActionButton
              spec={{
                action: 'collection.reject',
                permission: 'payouts.execute',
                kind: 'reason',
                danger: true,
              }}
              target={{ id: c.id }}
              viewerId={viewerId}
            />
          </div>
        )}
      </td>
    </tr>
  );
}
