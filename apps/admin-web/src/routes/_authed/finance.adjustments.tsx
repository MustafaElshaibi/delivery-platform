import { Notice } from '../../components/ui';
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
  useCurrencyExponents,
  StatusBadge,
  TextField,
  useFinanceAct,
  useFinList,
  useMarketMoney,
} from '../../components/finance';
import { ChoiceField, type ChoiceSource } from '../../components/choice-field';
import { CourierField, MerchantField, PartyField } from '../../components/choices';
import { useLocale, useT } from '../../i18n/i18n';
import { intlLocale } from '../../i18n/locale';
import { hasPermission } from '../../lib/permissions';
import { moneyText } from '../../lib/finance';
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
    partyId: z.uuid().optional(),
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
            onChange={(id) => void navigate({ search: (now) => ({ ...now, marketId: id }) })}
          />
          <label className="ws-field">
            <span className="ws-field__label">{t.finance.adjustments.filterStatus}</span>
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
                  {t.finance.adjustmentStatus[s]}
                </option>
              ))}
            </select>
          </label>
          <PartyField
            marketId={search.marketId}
            empty={t.choices.all}
            data-testid="adjustment-filter"
            value={search.partyId}
            onChange={(id) => void navigate({ search: (now) => ({ ...now, partyId: id }) })}
          />
        </div>
      </Card>
      <Card>
        <div className="overflow-x-auto">
          <table className="ws-table" data-testid="adjustments-table">
            <thead>
              <tr>
                <th>{t.finance.adjustments.kind}</th>
                <th>{t.finance.common.party}</th>
                <th className="ws-end">{t.finance.common.amount}</th>
                <th>{t.finance.common.status}</th>
                <th>{t.finance.adjustments.proposedBy}</th>
                <th>{t.finance.statements.actions}</th>
              </tr>
            </thead>
            <tbody>
              {list.items.map((a) => (
                <tr key={a.id} data-testid={`adjustment-${a.id}`}>
                  <td>
                    <div>{t.finance.adjustmentKind[a.kind] ?? a.kind}</div>
                    <div className="max-w-xs ws-caption text-text-muted">{a.reason}</div>
                    {a.status === 'REJECTED' && a.rejectReason && (
                      <div className="ws-caption text-danger">
                        {t.finance.adjustments.rejectReason}: {a.rejectReason}
                      </div>
                    )}
                    {a.status === 'APPROVED' && (
                      <div className="ws-caption text-success">
                        {t.finance.adjustments.nextStatement}
                      </div>
                    )}
                  </td>
                  <td>{a.partyId ? <PartyRef id={a.partyId} name={a.partyName} /> : '—'}</td>
                  <td className="ws-end whitespace-nowrap">
                    <Money minor={a.amountMinor} currency={a.currency} />
                  </td>
                  <td>
                    <StatusBadge
                      status={a.status}
                      label={t.finance.adjustmentStatus[a.status] ?? a.status}
                    />
                  </td>
                  <td>
                    <Actor id={a.proposedBy} viewerId={profile.id} />
                  </td>
                  <td>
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

const forCourier = (kind: (typeof TEMPLATES)[number]) => kind.startsWith('COURIER_');

/** The approved adjustments that were posted; a reversal undoes the posting of one of them. */
function PostedAdjustmentField(props: {
  value: string | undefined;
  onChange: (id: string | undefined) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const fetchFn = useServerFn(finAdjustments);
  const digits = useCurrencyExponents();
  const day = new Intl.DateTimeFormat(intlLocale(locale), { dateStyle: 'medium' });
  const source: ChoiceSource = {
    key: ['posted-adjustments', locale],
    // The server lists them; it does not search.
    asks: () => false,
    load: async ({ cursor }) => {
      const page = await fetchFn({ data: { status: 'APPROVED', ...(cursor ? { cursor } : {}) } });
      if (!page.ok) return page;
      const items = page.value.items
        .filter((a) => a.ledgerTransactionId && a.kind !== 'REVERSAL')
        .map((a) => ({
          id: a.ledgerTransactionId!,
          name: [t.finance.adjustmentKind[a.kind] ?? a.kind, a.partyName]
            .filter(Boolean)
            .join(' · '),
          detail: [
            moneyText(a.amountMinor, a.currency, digits.get(a.currency)),
            day.format(new Date(a.createdAt)),
            a.reason,
          ].join(' · '),
        }));
      return { ok: true, value: { items, nextCursor: page.value.nextCursor ?? null } };
    },
  };
  return (
    <ChoiceField
      label={t.finance.adjustments.reversesLabel}
      source={source}
      data-testid="adjustment-reverses"
      {...props}
    />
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
          <Notice data-testid="adjustment-proposed">{t.finance.adjustments.proposed}</Notice>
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
  const party = {
    value: partyId || undefined,
    onChange: (id: string | undefined) => setPartyId(id ?? ''),
    disabled: !marketId,
    ...(marketId ? { marketId } : { hint: t.choices.marketFirst }),
    'data-testid': 'adjustment-party',
  };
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
            if (!reverses) return setLocalError(t.finance.adjustments.reversesMissing);
            return act.run('adjustment.propose', undefined, {
              kind,
              reason: reason.trim(),
              reversesTransactionId: reverses,
              ...(evidenceFileId ? { evidenceFileId } : {}),
            });
          }
          const minor = money ? toMinor(amount, money.exponent) : null;
          if (!marketId || !money) return setLocalError(t.choices.marketFirst);
          if (!partyId) return setLocalError(t.finance.common.partyMissing);
          if (!minor || minor === '0') return setLocalError(t.finance.payouts.amountInvalid);
          act.run('adjustment.propose', undefined, {
            kind,
            reason: reason.trim(),
            marketId,
            partyId,
            amountMinor: minor,
            ...(evidenceFileId ? { evidenceFileId } : {}),
          });
        }}
      >
        <label className="ws-field">
          <span className="ws-field__label">{t.finance.adjustments.kind}</span>
          <select
            value={kind}
            onChange={(e) => {
              const next = e.target.value as (typeof TEMPLATES)[number];
              if (forCourier(next) !== forCourier(kind)) setPartyId('');
              setKind(next);
            }}
            className="ws-input"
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
          <PostedAdjustmentField
            value={reverses || undefined}
            onChange={(id) => setReverses(id ?? '')}
          />
        ) : (
          <>
            <MarketSelect
              value={marketId}
              onChange={(id) => {
                setMarketId(id);
                setPartyId('');
              }}
            />
            {forCourier(kind) ? <CourierField {...party} /> : <MerchantField {...party} />}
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
