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
  EvidenceUpload,
  Money,
  StatusBadge,
  TextField,
  useFinanceAct,
  useFinList,
  useMarketMoney,
} from '../../components/finance';
import { useT } from '../../i18n/i18n';
import { hasPermission } from '../../lib/permissions';
import { toMinor } from '../../lib/money';
import { finAdjustments } from '../../server/finance.functions';

const STATUSES = ['PROPOSED', 'APPROVED', 'REJECTED', 'EXPIRED'] as const;
const TEMPLATES = [
  'COMMISSION_UNDERCHARGED',
  'COMMISSION_OVERCHARGED',
  'MERCHANT_GOODWILL_CREDIT',
  'COURIER_GOODWILL_CREDIT',
  'COURIER_RECEIVABLE_RECOVERY',
  'REVERSAL',
] as const;

export const Route = createFileRoute('/_authed/finance/adjustments')({
  validateSearch: z.object({
    marketId: z.uuid().optional(),
    status: z.enum(STATUSES).optional(),
  }),
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'accounting.read')) throw redirect({ to: '/' });
  },
  component: AdjustmentsPage,
});

function AdjustmentsPage() {
  const t = useT();
  const search = Route.useSearch();
  const { profile } = Route.useRouteContext();
  const navigate = useNavigate({ from: Route.fullPath });
  const fetchFn = useServerFn(finAdjustments);
  const list = useFinList(['adjustments', search], (cursor) =>
    fetchFn({ data: { ...search, ...(cursor ? { cursor } : {}) } }),
  );
  const canApprove = hasPermission(profile, 'ledger.adjustments.approve');
  return (
    <div className="space-y-5">
      <Card title={t.finance.adjustments.title}>
        <div className="grid gap-3 sm:grid-cols-2">
          <MarketSelect
            value={search.marketId}
            optional={t.finance.payouts.allMarkets}
            onChange={(id) => void navigate({ search: { ...search, marketId: id } })}
          />
          <label className="block text-sm">
            <span className="mb-1 block font-medium">{t.finance.adjustments.filterStatus}</span>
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
                  {t.finance.adjustmentStatus[s]}
                </option>
              ))}
            </select>
          </label>
        </div>
      </Card>
      <Card>
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-testid="adjustments-table">
            <thead className="text-slate-500">
              <tr>
                <th className="py-2 text-start font-medium">{t.finance.adjustments.kind}</th>
                <th className="py-2 text-start font-medium">{t.finance.common.party}</th>
                <th className="py-2 text-end font-medium">{t.finance.common.amount}</th>
                <th className="py-2 text-start font-medium">{t.finance.common.status}</th>
                <th className="py-2 text-start font-medium">{t.finance.adjustments.proposedBy}</th>
                <th className="py-2 text-start font-medium">{t.finance.statements.actions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {list.items.map((a) => (
                <tr key={a.id} className="align-top" data-testid={`adjustment-${a.id}`}>
                  <td className="py-2">
                    <div>{t.finance.adjustmentKind[a.kind] ?? a.kind}</div>
                    <div className="max-w-xs text-xs text-slate-500">{a.reason}</div>
                    {a.status === 'REJECTED' && a.rejectReason && (
                      <div className="text-xs text-red-700">
                        {t.finance.adjustments.rejectReason}: {a.rejectReason}
                      </div>
                    )}
                    {a.status === 'APPROVED' && (
                      <div className="text-xs text-emerald-700">
                        {t.finance.adjustments.nextStatement}
                      </div>
                    )}
                  </td>
                  <td className="py-2">
                    {a.partyId ? <PartyRef id={a.partyId} name={a.partyName} /> : '—'}
                  </td>
                  <td className="py-2 text-end">
                    <Money minor={a.amountMinor} currency={a.currency} />
                  </td>
                  <td className="py-2">
                    <StatusBadge
                      status={a.status}
                      label={t.finance.adjustmentStatus[a.status] ?? a.status}
                    />
                  </td>
                  <td className="py-2">
                    <Actor id={a.proposedBy} viewerId={profile.id} />
                  </td>
                  <td className="py-2">
                    {canApprove && a.status === 'PROPOSED' && (
                      <div className="flex flex-wrap gap-2">
                        <ActionButton
                          spec={{
                            action: 'adjustment.approve',
                            permission: 'ledger.adjustments.approve',
                            kind: 'approve',
                            firstActor: 'proposedBy',
                          }}
                          target={{
                            id: a.id,
                            version: a.version,
                            approvalHash: a.approvalHash,
                            firstActorId: a.proposedBy,
                          }}
                          viewerId={profile.id}
                        />
                        <ActionButton
                          spec={{
                            action: 'adjustment.reject',
                            permission: 'ledger.adjustments.approve',
                            kind: 'reason',
                            danger: true,
                            firstActor: 'proposedBy',
                          }}
                          target={{ id: a.id, version: a.version, firstActorId: a.proposedBy }}
                          viewerId={profile.id}
                        />
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <ListState list={list} empty={t.finance.adjustments.empty} />
      </Card>
      {hasPermission(profile, 'ledger.adjustments.propose') && (
        <ProposeForm defaultMarketId={search.marketId} />
      )}
    </div>
  );
}

function ProposeForm({ defaultMarketId }: { defaultMarketId?: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [marketId, setMarketId] = useState<string | undefined>(defaultMarketId);
  const [kind, setKind] = useState<(typeof TEMPLATES)[number]>('MERCHANT_GOODWILL_CREDIT');
  const [partyId, setPartyId] = useState('');
  const [amount, setAmount] = useState('');
  const [reverses, setReverses] = useState('');
  const [reason, setReason] = useState('');
  const [evidenceFileId, setEvidenceFileId] = useState<string | null>(null);
  const [localError, setLocalError] = useState('');
  const [done, setDone] = useState(false);
  const money = useMarketMoney(marketId);
  const act = useFinanceAct(() => {
    setDone(true);
    setOpen(false);
    setAmount('');
    setReason('');
    setReverses('');
    setEvidenceFileId(null);
  });
  if (!open) {
    return (
      <div className="space-y-2">
        {done && (
          <p role="status" className="text-sm text-emerald-700" data-testid="adjustment-proposed">
            {t.finance.adjustments.proposed}
          </p>
        )}
        <Button
          data-testid="act-adjustment.propose"
          onClick={() => {
            setDone(false);
            setOpen(true);
          }}
        >
          {t.finance.actions['adjustment.propose']}
        </Button>
      </div>
    );
  }
  const reversal = kind === 'REVERSAL';
  return (
    <Card title={t.finance.adjustments.proposeTitle}>
      <form
        className="grid gap-3 sm:grid-cols-2"
        data-testid="form-adjustment.propose"
        onSubmit={(e) => {
          e.preventDefault();
          setLocalError('');
          if (reason.trim().length < 3) return setLocalError(t.finance.adjustments.reasonLabel);
          if (reversal) {
            if (!/^[0-9a-f-]{36}$/i.test(reverses.trim())) {
              return setLocalError(t.finance.adjustments.reversesLabel);
            }
            return act.run('adjustment.propose', undefined, {
              kind,
              reason: reason.trim(),
              reversesTransactionId: reverses.trim(),
              ...(evidenceFileId ? { evidenceFileId } : {}),
            });
          }
          const minor = money ? toMinor(amount, money.exponent) : null;
          if (!marketId || !money) return setLocalError(t.finance.common.pickMarketFirst);
          if (!minor || minor === '0') return setLocalError(t.finance.payouts.amountInvalid);
          if (!/^[0-9a-f-]{36}$/i.test(partyId.trim())) {
            return setLocalError(t.finance.adjustments.partyLabel);
          }
          act.run('adjustment.propose', undefined, {
            kind,
            reason: reason.trim(),
            marketId,
            partyId: partyId.trim(),
            amountMinor: minor,
            ...(evidenceFileId ? { evidenceFileId } : {}),
          });
        }}
      >
        <label className="block text-sm">
          <span className="mb-1 block font-medium">{t.finance.adjustments.kind}</span>
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value as (typeof TEMPLATES)[number])}
            className="w-full rounded-md border border-slate-300 px-3 py-2"
            data-testid="adjustment-kind"
          >
            {TEMPLATES.map((k) => (
              <option key={k} value={k}>
                {t.finance.adjustmentKind[k]}
              </option>
            ))}
          </select>
        </label>
        {reversal ? (
          <TextField
            label={t.finance.adjustments.reversesLabel}
            dir="ltr"
            value={reverses}
            onChange={(e) => setReverses(e.target.value)}
          />
        ) : (
          <>
            <MarketSelect value={marketId} onChange={setMarketId} />
            <TextField
              label={t.finance.adjustments.partyLabel}
              dir="ltr"
              value={partyId}
              onChange={(e) => setPartyId(e.target.value)}
              data-testid="adjustment-party"
            />
            <TextField
              label={`${t.finance.adjustments.amountLabel}${money ? ` (${money.currency})` : ''}`}
              inputMode="decimal"
              dir="ltr"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              data-testid="adjustment-amount"
            />
          </>
        )}
        <div className="sm:col-span-2">
          <TextField
            label={t.finance.adjustments.reasonLabel}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            data-testid="adjustment-reason"
          />
          <div className="mt-3">
            <EvidenceUpload purpose="LEDGER_ADJUSTMENT_EVIDENCE" onChange={setEvidenceFileId} />
          </div>
        </div>
        {(localError || act.error) && (
          <div className="sm:col-span-2">
            <Alert>{localError || act.error}</Alert>
          </div>
        )}
        <div className="flex gap-2 sm:col-span-2">
          <Button type="submit" disabled={act.pending} data-testid="submit-adjustment.propose">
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
