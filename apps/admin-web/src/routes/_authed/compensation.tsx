import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { IncidentEvidencePanel } from '../../components/incident-evidence';
import { Alert, Button, Card, TextField } from '../../components/ui';
import { useDescribeError, useT } from '../../i18n/i18n';
import { shortRef } from '../../lib/delivery-labels';
import { formatMinor, toMinor } from '../../lib/money';
import { hasPermission } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import {
  type Compensation,
  decideCompensation,
  listCompensation,
  listCompensationCandidates,
  proposeCompensation,
} from '../../server/compensation.functions';

/**
 * Compensation for failed deliveries (T-DELIVERY-014): proposed by one person, decided by
 * another. The API enforces both; this view only hides buttons that would be refused.
 */
export const Route = createFileRoute('/_authed/compensation')({
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'compensation.read')) throw redirect({ to: '/' });
  },
  component: CompensationPage,
});

const PROPOSALS_KEY = ['admin-compensation'];

function CompensationPage() {
  const t = useT();
  const describe = useDescribeError();
  const { profile } = Route.useRouteContext();
  const canManage = hasPermission(profile, 'compensation.manage');
  const canAttach = hasPermission(profile, 'deliveries.manage');
  const listFn = useServerFn(listCompensation);
  const list = useQuery({ queryKey: PROPOSALS_KEY, queryFn: () => listFn(), staleTime: 0 });
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">{t.compensation.title}</h1>
      <p className="max-w-3xl text-sm text-slate-600">{t.compensation.intro}</p>
      {canManage && <ProposeCard canAttach={canAttach} />}
      <Card title={t.compensation.proposals}>
        {list.isPending && <p className="text-sm text-slate-500">{t.common.loading}</p>}
        {list.data && !list.data.ok && <Alert>{describe(list.data.error)}</Alert>}
        {list.data?.ok && list.data.value.length === 0 && (
          <p className="text-sm text-slate-500">{t.compensation.none}</p>
        )}
        {list.data?.ok && list.data.value.length > 0 && (
          <ul className="divide-y divide-slate-100" data-testid="compensation-list">
            {list.data.value.map((p) => (
              <ProposalRow
                key={p.id}
                proposal={p}
                canManage={canManage}
                canAttach={canAttach}
                viewerId={profile.id}
              />
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

function ProposeCard({ canAttach }: { canAttach: boolean }) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const candidatesFn = useServerFn(listCompensationCandidates);
  const proposeFn = useServerFn(proposeCompensation);
  const candidates = useQuery({
    queryKey: ['admin-compensation-candidates'],
    queryFn: () => candidatesFn(),
    staleTime: 0,
  });
  const [incidentId, setIncidentId] = useState('');
  const [beneficiary, setBeneficiary] = useState<'COURIER' | 'MERCHANT' | ''>('');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [badAmount, setBadAmount] = useState(false);
  const propose = useMutation({
    mutationFn: (data: Parameters<typeof proposeFn>[0]['data']) => proposeFn({ data }),
    onSuccess: async (result) => {
      if (!result.ok) return;
      setAmount('');
      setReason('');
      setBeneficiary('');
      await queryClient.invalidateQueries({ queryKey: PROPOSALS_KEY });
    },
  });
  const rows = candidates.data?.ok ? candidates.data.value : [];
  const chosen = rows.find((c) => c.incidentId === incidentId);
  // The party held responsible is not offered (the API refuses it too).
  const allowed = (['COURIER', 'MERCHANT'] as const).filter(
    (p) => chosen && p !== chosen.responsibleParty && (p !== 'COURIER' || chosen.hasCourier),
  );

  return (
    <Card title={t.compensation.propose}>
      {candidates.data && !candidates.data.ok && <Alert>{describe(candidates.data.error)}</Alert>}
      {candidates.data?.ok && rows.length === 0 && (
        <p className="text-sm text-slate-500">{t.compensation.noIncidents}</p>
      )}
      {rows.length > 0 && (
        <form
          className="grid max-w-xl gap-3"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (!chosen || !beneficiary) return;
            const amountMinor = toMinor(amount, chosen.currencyExponent);
            setBadAmount(!amountMinor || amountMinor === '0');
            if (!amountMinor || amountMinor === '0') return;
            propose.mutate({ incidentId, beneficiary, amountMinor, reason });
          }}
        >
          <label className="block text-sm font-medium">
            {t.compensation.incident}
            <select
              value={incidentId}
              onChange={(e) => {
                setIncidentId(e.target.value);
                setBeneficiary('');
                propose.reset();
              }}
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2"
            >
              <option value="">{t.compensation.chooseIncident}</option>
              {rows.map((c) => (
                <option key={c.incidentId} value={c.incidentId}>
                  {shortRef(c.orderId)} · {c.storeName} ·{' '}
                  {t.compensation.responsible(
                    t.compensation.party[c.responsibleParty] ?? c.responsibleParty,
                  )}
                </option>
              ))}
            </select>
          </label>
          {chosen && (
            <IncidentEvidencePanel key={incidentId} incidentId={incidentId} canAttach={canAttach} />
          )}
          <label className="block text-sm font-medium">
            {t.compensation.beneficiary}
            <select
              value={beneficiary}
              onChange={(e) => setBeneficiary(e.target.value as 'COURIER' | 'MERCHANT' | '')}
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2"
            >
              <option value="">{t.compensation.chooseBeneficiary}</option>
              {allowed.map((p) => (
                <option key={p} value={p}>
                  {t.compensation.party[p]}
                </option>
              ))}
            </select>
          </label>
          <TextField
            label={t.compensation.amount(chosen?.currency ?? '')}
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
          {badAmount && <Alert>{t.compensation.invalidAmount}</Alert>}
          <TextField
            label={t.compensation.reason}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <div>
            <Button
              type="submit"
              disabled={!hydrated || propose.isPending || !beneficiary || reason.trim().length < 3}
            >
              {t.compensation.submit}
            </Button>
          </div>
          {propose.data && !propose.data.ok && <Alert>{describe(propose.data.error)}</Alert>}
          {propose.data?.ok && (
            <p role="status" className="text-sm text-green-700">
              {t.compensation.sent}
            </p>
          )}
        </form>
      )}
    </Card>
  );
}

function ProposalRow({
  proposal: p,
  canManage,
  canAttach,
  viewerId,
}: {
  proposal: Compensation;
  canManage: boolean;
  canAttach: boolean;
  viewerId: string;
}) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const decideFn = useServerFn(decideCompensation);
  const decide = useMutation({
    mutationFn: (step: 'approve' | 'reject') => decideFn({ data: { id: p.id, step } }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: PROPOSALS_KEY }),
  });
  const pending = canManage && p.status === 'PROPOSED';

  return (
    <li className="space-y-2 py-3 text-sm" data-testid={`compensation-${p.orderId}`}>
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <span className="font-medium">{shortRef(p.orderId)}</span>
        <span>{p.storeName}</span>
        <span>{t.compensation.party[p.beneficiary] ?? p.beneficiary}</span>
        <bdi dir="ltr" className="font-semibold">
          {formatMinor(p.amountMinor, p.currencyExponent)} {p.currency}
        </bdi>
        <span className="rounded bg-slate-100 px-2 py-0.5 text-xs" data-status={p.status}>
          {t.compensation.status[p.status] ?? p.status}
        </span>
      </div>
      <p className="text-slate-600">“{p.reason}”</p>
      <IncidentEvidencePanel incidentId={p.incidentId} canAttach={canAttach} />
      {pending && p.proposedBy === viewerId && (
        <p className="text-slate-500">{t.compensation.waitingOther}</p>
      )}
      {pending && p.proposedBy !== viewerId && (
        <div className="flex gap-2">
          <Button disabled={!hydrated || decide.isPending} onClick={() => decide.mutate('approve')}>
            {t.compensation.approve}
          </Button>
          <Button
            variant="ghost"
            disabled={!hydrated || decide.isPending}
            onClick={() => decide.mutate('reject')}
          >
            {t.compensation.reject}
          </Button>
        </div>
      )}
      {decide.data && !decide.data.ok && <Alert>{describe(decide.data.error)}</Alert>}
    </li>
  );
}
