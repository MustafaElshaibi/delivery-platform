import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { useDescribeError, useLocale, useT } from '../i18n/i18n';
import { intlLocale } from '../i18n/locale';
import { formatMinor } from '../lib/money';
import { useHydrated } from '../lib/use-hydrated';
import {
  type CashDiscrepancy,
  decideCashDiscrepancy,
  listCashDiscrepancies,
} from '../server/cash.functions';
import { Alert, Button } from './ui';

/**
 * Cash differences with their four-eyes review (T-SETTLEMENT-003): propose a settlement with a
 * reason; someone else approves or rejects it. The API enforces both rules (by user id); this view
 * only avoids offering the proposer buttons that would be refused.
 */
export function CashReview({
  marketId,
  courierId,
  exponent,
  canDecide,
  viewerId,
  onlyOpen = true,
}: {
  marketId: string;
  courierId?: string;
  exponent: number;
  canDecide: boolean;
  viewerId: string;
  onlyOpen?: boolean;
}) {
  const t = useT();
  const describe = useDescribeError();
  const listFn = useServerFn(listCashDiscrepancies);
  const list = useQuery({
    queryKey: ['admin-cash-discrepancies', marketId, courierId ?? null],
    queryFn: () => listFn({ data: { marketId, ...(courierId ? { courierId } : {}) } }),
    staleTime: 0,
  });
  if (list.isPending) return <p className="text-sm text-slate-500">{t.common.loading}</p>;
  if (list.data && !list.data.ok) return <Alert>{describe(list.data.error)}</Alert>;
  if (!list.data?.ok) return null;
  const rows = onlyOpen ? list.data.value.filter((d) => d.status !== 'RESOLVED') : list.data.value;
  if (rows.length === 0) {
    return <p className="text-sm text-slate-500">{t.recon.nothingToReview}</p>;
  }
  return (
    <ul className="divide-y divide-slate-100" data-testid="cash-review">
      {rows.map((d) => (
        <ReviewRow
          key={d.id}
          d={d}
          exponent={exponent}
          canDecide={canDecide}
          viewerId={viewerId}
          queryKey={['admin-cash-discrepancies', marketId, courierId ?? null]}
        />
      ))}
    </ul>
  );
}

function ReviewRow({
  d,
  exponent,
  canDecide,
  viewerId,
  queryKey,
}: {
  d: CashDiscrepancy;
  exponent: number;
  canDecide: boolean;
  viewerId: string;
  queryKey: unknown[];
}) {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const decideFn = useServerFn(decideCashDiscrepancy);
  const [resolution, setResolution] = useState('');
  const [reason, setReason] = useState('');
  const decide = useMutation({
    mutationFn: (input: Parameters<typeof decideFn>[0]['data']) => decideFn({ data: input }),
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey });
      await queryClient.invalidateQueries({ queryKey: ['admin-cash-reconciliation'] });
      await queryClient.invalidateQueries({ queryKey: ['admin-courier-cash'] });
    },
    onSuccess: (r) => {
      if (r.ok) {
        setReason('');
        setResolution('');
      }
    },
  });
  const short = d.differenceMinor.startsWith('-');
  const merchant = d.custody === 'MERCHANT';
  const resolutionName = (code: string) =>
    code === 'NO_LEDGER_EFFECT' ? t.merchantCouriers.noEffect : (t.recon.resolution[code] ?? code);
  const amount = (
    <bdi dir="ltr">
      {formatMinor(short ? d.differenceMinor.slice(1) : d.differenceMinor, exponent)} {d.currency}
    </bdi>
  );
  const when = new Intl.DateTimeFormat(intlLocale(locale), {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(d.createdAt));
  const mine = d.proposedBy === viewerId;

  return (
    <li className="space-y-2 py-3 text-sm" data-testid={`discrepancy-${d.id}`}>
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <span className="font-medium">{t.recon.kind[d.kind] ?? d.kind}</span>
        <span>{d.courierName}</span>
        <span className="font-semibold" data-testid="discrepancy-amount">
          {amount}
        </span>
        <span className="text-slate-500">{when}</span>
        <span className="rounded bg-slate-100 px-2 py-0.5 text-xs" data-status={d.status}>
          {t.recon.status[d.status] ?? d.status}
        </span>
      </div>
      <p className="text-slate-600" data-testid="discrepancy-custody" data-custody={d.custody}>
        {t.merchantCouriers.custodyLabel}: {t.merchantCouriers.custody[d.custody] ?? d.custody}
      </p>
      {d.status === 'RESOLVED' && d.resolution === 'NO_LEDGER_EFFECT' && (
        <p className="text-slate-600">{t.merchantCouriers.noEffect}</p>
      )}
      {d.note && (
        <p className="text-slate-600">
          {t.recon.recordedNote}: “{d.note}”
        </p>
      )}
      {d.status === 'PROPOSED' && d.proposedResolution && (
        <p data-testid="discrepancy-proposal">
          {t.recon.proposed(resolutionName(d.proposedResolution), d.proposalReason ?? '')}
        </p>
      )}
      {canDecide && d.status === 'OPEN' && merchant && (
        <form
          className="grid gap-2 md:grid-cols-[1fr_auto] md:items-end"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            decide.mutate({ step: 'propose', id: d.id, resolution: 'NO_LEDGER_EFFECT', reason });
          }}
        >
          <input
            aria-label={t.recon.reason}
            placeholder={t.recon.reason}
            value={reason}
            maxLength={500}
            onChange={(e) => setReason(e.target.value)}
            className="rounded-md border border-slate-300 px-3 py-2"
          />
          <Button
            type="submit"
            disabled={!hydrated || decide.isPending || reason.trim().length < 3}
          >
            {t.merchantCouriers.closeNoEffect}
          </Button>
        </form>
      )}
      {canDecide && d.status === 'OPEN' && !merchant && !short && (
        <p className="text-slate-500">{t.recon.notResolvable}</p>
      )}
      {canDecide && d.status === 'OPEN' && !merchant && short && (
        <form
          className="grid gap-2 md:grid-cols-[16rem_1fr_auto] md:items-end"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (!resolution) return;
            decide.mutate({
              step: 'propose',
              id: d.id,
              resolution: resolution as 'COURIER_RESPONSIBLE' | 'WRITE_OFF',
              reason,
            });
          }}
        >
          <select
            aria-label={t.recon.chooseResolution}
            value={resolution}
            onChange={(e) => setResolution(e.target.value)}
            className="rounded-md border border-slate-300 px-3 py-2"
          >
            <option value="">{t.recon.chooseResolution}</option>
            <option value="COURIER_RESPONSIBLE">{t.recon.resolution.COURIER_RESPONSIBLE}</option>
            <option value="WRITE_OFF">{t.recon.resolution.WRITE_OFF}</option>
          </select>
          <input
            aria-label={t.recon.reason}
            placeholder={t.recon.reason}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="rounded-md border border-slate-300 px-3 py-2"
          />
          <Button type="submit" disabled={!hydrated || decide.isPending || !resolution}>
            {t.recon.propose}
          </Button>
        </form>
      )}
      {canDecide && d.status === 'PROPOSED' && mine && (
        <p className="text-slate-500" data-testid="waiting-other">
          {t.recon.waitingOther}
        </p>
      )}
      {canDecide && d.status === 'PROPOSED' && !mine && (
        <div className="flex gap-2">
          <Button
            disabled={!hydrated || decide.isPending}
            onClick={() => decide.mutate({ step: 'approve', id: d.id })}
          >
            {t.recon.approve}
          </Button>
          <Button
            variant="ghost"
            disabled={!hydrated || decide.isPending}
            onClick={() => decide.mutate({ step: 'reject', id: d.id })}
          >
            {t.recon.reject}
          </Button>
        </div>
      )}
      {decide.data && !decide.data.ok && <Alert>{describe(decide.data.error)}</Alert>}
    </li>
  );
}
