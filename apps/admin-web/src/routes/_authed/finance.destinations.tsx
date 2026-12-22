import { createFileRoute, redirect, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { z } from '../../lib/zod';
import {
  ActionButton,
  Actor,
  Alert,
  Button,
  Card,
  PartyRef,
  ListState,
  MarketSelect,
  StatusBadge,
  TextField,
  useFinanceAct,
  useFinList,
} from '../../components/finance';
import { useT } from '../../i18n/i18n';
import { hasPermission } from '../../lib/permissions';
import { finDestinations } from '../../server/finance.functions';

export const Route = createFileRoute('/_authed/finance/destinations')({
  validateSearch: z.object({ marketId: z.uuid().optional(), partyId: z.uuid().optional() }),
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'settlements.read')) throw redirect({ to: '/' });
  },
  component: DestinationsPage,
});

function DestinationsPage() {
  const t = useT();
  const search = Route.useSearch();
  const { profile } = Route.useRouteContext();
  const navigate = useNavigate({ from: Route.fullPath });
  const canManage = hasPermission(profile, 'payout_destinations.manage');
  const fetchFn = useServerFn(finDestinations);
  const list = useFinList(['destinations', search], (cursor) =>
    fetchFn({ data: { ...search, ...(cursor ? { cursor } : {}) } }),
  );
  return (
    <div className="space-y-5">
      <Card title={t.finance.destinations.title}>
        <MarketSelect
          value={search.marketId}
          optional={t.finance.payouts.allMarkets}
          onChange={(id) => void navigate({ search: { ...search, marketId: id } })}
        />
      </Card>
      <Card>
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-testid="destinations-table">
            <thead className="text-slate-500">
              <tr>
                <th className="py-2 text-start font-medium">{t.finance.common.party}</th>
                <th className="py-2 text-start font-medium">{t.finance.common.method}</th>
                <th className="py-2 text-start font-medium">{t.finance.destinations.details}</th>
                <th className="py-2 text-start font-medium">{t.finance.common.status}</th>
                <th className="py-2 text-start font-medium">{t.finance.destinations.proposedBy}</th>
                <th className="py-2 text-start font-medium">{t.finance.statements.actions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {list.items.map((d) => (
                <tr key={d.id} data-testid={`destination-${d.id}`} className="align-top">
                  <td className="py-2">
                    <PartyRef id={d.partyId} name={d.partyName} />
                  </td>
                  <td className="py-2">{t.finance.method[d.method] ?? d.method}</td>
                  <td className="py-2">
                    <bdi dir="ltr" data-testid="masked">
                      {d.maskedDetails}
                    </bdi>{' '}
                    (v{d.version})
                  </td>
                  <td className="py-2">
                    <StatusBadge
                      status={d.status}
                      label={t.finance.destinationStatus[d.status] ?? d.status}
                    />
                  </td>
                  <td className="py-2">
                    <Actor id={d.proposedBy} viewerId={profile.id} />
                  </td>
                  <td className="py-2">
                    {canManage && (
                      <div className="flex flex-wrap gap-2">
                        {d.status === 'PENDING_VERIFICATION' && (
                          <>
                            <ActionButton
                              spec={{
                                action: 'destination.verify',
                                permission: 'payout_destinations.manage',
                                kind: 'plain',
                                firstActor: 'proposedBy',
                              }}
                              target={{ id: d.id, firstActorId: d.proposedBy }}
                              viewerId={profile.id}
                            />
                            <ActionButton
                              spec={{
                                action: 'destination.reject',
                                permission: 'payout_destinations.manage',
                                kind: 'reason',
                                danger: true,
                              }}
                              target={{ id: d.id }}
                              viewerId={profile.id}
                            />
                          </>
                        )}
                        {d.status === 'VERIFIED' && (
                          <ActionButton
                            spec={{
                              action: 'destination.retire',
                              permission: 'payout_destinations.manage',
                              kind: 'reason',
                              danger: true,
                            }}
                            target={{ id: d.id }}
                            viewerId={profile.id}
                          />
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <ListState list={list} empty={t.finance.destinations.empty} />
      </Card>
      {canManage && <ProposeForm defaultMarketId={search.marketId} />}
    </div>
  );
}

const PARTY_TYPES = ['MERCHANT', 'COURIER'] as const;
const METHODS = ['BANK_TRANSFER', 'CASH', 'PROVIDER'] as const;

function ProposeForm({ defaultMarketId }: { defaultMarketId?: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [marketId, setMarketId] = useState<string | undefined>(defaultMarketId);
  const [partyType, setPartyType] = useState<(typeof PARTY_TYPES)[number]>('MERCHANT');
  const [partyId, setPartyId] = useState('');
  const [method, setMethod] = useState<(typeof METHODS)[number]>('BANK_TRANSFER');
  const [d, setD] = useState({ name: '', bankName: '', accountNumber: '', iban: '', phone: '' });
  const [localError, setLocalError] = useState('');
  const [done, setDone] = useState(false);
  const act = useFinanceAct(() => {
    // The details are write-only: nothing of them stays in the form once sent.
    setD({ name: '', bankName: '', accountNumber: '', iban: '', phone: '' });
    setPartyId('');
    setDone(true);
    setOpen(false);
  });
  const set = (k: keyof typeof d) => (e: { target: { value: string } }) =>
    setD((x) => ({ ...x, [k]: e.target.value }));
  if (!open) {
    return (
      <div className="space-y-2">
        {done && (
          <p role="status" className="text-sm text-emerald-700" data-testid="destination-proposed">
            {t.finance.destinations.proposed}
          </p>
        )}
        <Button
          data-testid="act-destination.propose"
          onClick={() => {
            setDone(false);
            setOpen(true);
          }}
        >
          {t.finance.actions['destination.propose']}
        </Button>
      </div>
    );
  }
  return (
    <Card title={t.finance.actions['destination.propose']}>
      <form
        className="grid gap-3 sm:grid-cols-2"
        data-testid="form-destination.propose"
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault();
          setLocalError('');
          if (!marketId || !/^[0-9a-f-]{36}$/i.test(partyId.trim()) || d.name.trim().length < 2) {
            return setLocalError(t.finance.common.pickMarketFirst);
          }
          const details = Object.fromEntries(
            Object.entries(d)
              .map(([k, v]) => [k, v.trim()])
              .filter(([, v]) => v),
          );
          act.run('destination.propose', undefined, {
            partyType,
            partyId: partyId.trim(),
            marketId,
            method,
            details,
          });
        }}
      >
        <MarketSelect value={marketId} onChange={setMarketId} />
        <label className="block text-sm">
          <span className="mb-1 block font-medium">{t.finance.destinations.partyType}</span>
          <select
            value={partyType}
            onChange={(e) => setPartyType(e.target.value as (typeof PARTY_TYPES)[number])}
            className="w-full rounded-md border border-slate-300 px-3 py-2"
          >
            {PARTY_TYPES.map((p) => (
              <option key={p} value={p}>
                {t.finance.destinations[p]}
              </option>
            ))}
          </select>
        </label>
        <TextField
          label={t.finance.common.partyId}
          dir="ltr"
          value={partyId}
          onChange={(e) => setPartyId(e.target.value)}
        />
        <label className="block text-sm">
          <span className="mb-1 block font-medium">{t.finance.common.method}</span>
          <select
            value={method}
            onChange={(e) => setMethod(e.target.value as (typeof METHODS)[number])}
            className="w-full rounded-md border border-slate-300 px-3 py-2"
          >
            {METHODS.map((m) => (
              <option key={m} value={m}>
                {t.finance.method[m]}
              </option>
            ))}
          </select>
        </label>
        <TextField
          label={t.finance.destinations.holder}
          value={d.name}
          onChange={set('name')}
          autoComplete="off"
        />
        <TextField
          label={t.finance.destinations.bank}
          value={d.bankName}
          onChange={set('bankName')}
          autoComplete="off"
        />
        <TextField
          label={t.finance.destinations.account}
          dir="ltr"
          value={d.accountNumber}
          onChange={set('accountNumber')}
          autoComplete="off"
        />
        <TextField
          label={t.finance.destinations.iban}
          dir="ltr"
          value={d.iban}
          onChange={set('iban')}
          autoComplete="off"
        />
        <TextField
          label={t.finance.destinations.phone}
          dir="ltr"
          value={d.phone}
          onChange={set('phone')}
          autoComplete="off"
        />
        <p className="text-xs text-slate-500 sm:col-span-2">{t.finance.destinations.writeOnly}</p>
        {(localError || act.error) && (
          <div className="sm:col-span-2">
            <Alert>{localError || act.error}</Alert>
          </div>
        )}
        <div className="flex gap-2 sm:col-span-2">
          <Button type="submit" disabled={act.pending} data-testid="submit-destination.propose">
            {t.finance.common.send}
          </Button>
          <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
            {t.finance.common.cancel}
          </Button>
        </div>
      </form>
    </Card>
  );
}
