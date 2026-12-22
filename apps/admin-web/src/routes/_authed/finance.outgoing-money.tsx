import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useRef, useState } from 'react';
import { Actor, FIN } from '../../components/finance';
import { Alert, Button, Card, TextField } from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { hasPermission } from '../../lib/permissions';
import { askStepUp } from '../../lib/step-up';
import {
  outgoingAct,
  outgoingState,
  type OutgoingState,
} from '../../server/outgoing-money.functions';

export const Route = createFileRoute('/_authed/finance/outgoing-money')({
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'payments.outgoing.hold')) throw redirect({ to: '/' });
  },
  component: OutgoingMoneyPage,
});

type Act =
  | { action: 'hold'; reason: string }
  | { action: 'propose'; evidence: string }
  | { action: 'approve'; proposalId: string }
  | { action: 'reject'; proposalId: string; note: string };

/** One write. The key is reused when the same request is repeated (after step-up, say). */
function useOutgoingAct() {
  const t = useT();
  const describe = useDescribeError();
  const act = useServerFn(outgoingAct);
  const client = useQueryClient();
  const last = useRef<{ sig: string; key: string } | null>(null);
  const [error, setError] = useState('');
  const mutation = useMutation({
    mutationFn: (p: Act) => {
      const sig = JSON.stringify(p);
      if (last.current?.sig !== sig) last.current = { sig, key: crypto.randomUUID() };
      return act({ data: { ...p, idempotencyKey: last.current.key } });
    },
    onSuccess: (result) => {
      if (result.ok) {
        last.current = null;
        setError('');
      } else {
        askStepUp(result);
        setError(describe(result.error));
      }
      void client.invalidateQueries({ queryKey: [FIN, 'outgoing-money'] });
    },
    onError: () => setError(t.common.unexpected('NETWORK')),
  });
  return { error, pending: mutation.isPending, run: mutation.mutate };
}

function OutgoingMoneyPage() {
  const t = useT();
  const describe = useDescribeError();
  const fetchFn = useServerFn(outgoingState);
  const state = useQuery({
    queryKey: [FIN, 'outgoing-money'],
    queryFn: () => fetchFn(),
    staleTime: 0,
  });
  if (!state.data) {
    return <p className="text-sm text-slate-500">{t.finance.common.loading}</p>;
  }
  if (!state.data.ok) return <Alert>{describe(state.data.error)}</Alert>;
  return <Loaded state={state.data.value} />;
}

function Loaded({ state }: { state: OutgoingState }) {
  const t = useT();
  const locale = useLocale();
  const { profile } = Route.useRouteContext();
  const canRelease = hasPermission(profile, 'payments.outgoing.release');
  const act = useOutgoingAct();
  const [reason, setReason] = useState('');
  const [evidence, setEvidence] = useState('');
  const [note, setNote] = useState('');
  const when = (iso: string) => new Date(iso).toLocaleString(locale === 'ar' ? 'ar' : 'en-GB');
  const pending = state.pendingProposal;
  const own = pending?.proposedBy === profile.id;
  const causes = t.outgoing.causes as Record<string, string>;
  const code = (value: string | null | undefined) => (
    <bdi dir="ltr" className="font-mono text-xs">
      {value ?? '—'}
    </bdi>
  );
  return (
    <div className="space-y-5">
      <Card title={t.outgoing.title}>
        <p className="mb-3 text-sm text-slate-600">{t.outgoing.intro}</p>
        <p
          data-testid="outgoing-state"
          data-held={state.held}
          className={`font-semibold ${state.held ? 'text-red-700' : 'text-emerald-800'}`}
        >
          {state.held ? t.outgoing.held : t.outgoing.open}
        </p>
        <ul className="mt-2 list-inside list-disc text-sm" data-testid="outgoing-causes">
          {state.causes.map((cause) => (
            <li key={cause}>{causes[cause] ?? cause}</li>
          ))}
        </ul>
        <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-slate-500">{t.outgoing.refundsWaiting}</dt>
            <dd data-testid="refunds-waiting">{state.refundsWaiting}</dd>
          </div>
          <div>
            <dt className="text-slate-500">{t.outgoing.payoutsWaiting}</dt>
            <dd data-testid="payouts-waiting">{state.payoutsWaiting}</dd>
          </div>
          <div>
            <dt className="text-slate-500">{t.outgoing.currentDatabase}</dt>
            <dd>{code(state.currentFingerprint)}</dd>
          </div>
          <div>
            <dt className="text-slate-500">{t.outgoing.confirmedDatabase}</dt>
            <dd>{code(state.confirmedFingerprint)}</dd>
          </div>
        </dl>
      </Card>

      {act.error && <Alert>{act.error}</Alert>}

      <Card title={t.outgoing.holdTitle}>
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            act.run({ action: 'hold', reason });
          }}
        >
          <p className="text-sm text-slate-600">{t.outgoing.holdHelp}</p>
          <TextField
            label={t.outgoing.reason}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <Button
            type="submit"
            variant="danger"
            data-testid="hold-submit"
            disabled={act.pending || reason.trim().length < 3}
          >
            {t.outgoing.holdSubmit}
          </Button>
        </form>
      </Card>

      {(state.held || pending) && (
        <Card title={pending ? t.outgoing.pending : t.outgoing.releaseTitle}>
          {pending && (
            <div className="space-y-2 text-sm" data-testid="pending-release">
              <p className="whitespace-pre-wrap">{pending.evidence}</p>
              <p className="text-slate-500">
                {t.outgoing.proposedBy}: <Actor id={pending.proposedBy} viewerId={profile.id} /> ·{' '}
                {when(pending.proposedAt)}
              </p>
              {!canRelease && <p role="note">{t.outgoing.noPermission}</p>}
              {canRelease && own && (
                <p role="note" className="text-amber-700" data-testid="own-proposal">
                  {t.outgoing.ownProposal}
                </p>
              )}
              {canRelease && !own && (
                <div className="space-y-2">
                  <Button
                    data-testid="approve-release"
                    disabled={act.pending}
                    onClick={() => act.run({ action: 'approve', proposalId: pending.id })}
                  >
                    {t.outgoing.approve}
                  </Button>
                  <TextField
                    label={t.outgoing.note}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                  />
                  <Button
                    variant="danger"
                    data-testid="reject-release"
                    disabled={act.pending || note.trim().length < 3}
                    onClick={() => act.run({ action: 'reject', proposalId: pending.id, note })}
                  >
                    {t.outgoing.reject}
                  </Button>
                </div>
              )}
            </div>
          )}
          {!pending && !canRelease && <p className="text-sm">{t.outgoing.noPermission}</p>}
          {!pending && canRelease && (
            <form
              className="space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                act.run({ action: 'propose', evidence });
              }}
            >
              <p className="text-sm text-slate-600">{t.outgoing.releaseHelp}</p>
              <label className="block text-sm">
                <span className="mb-1 block font-medium">{t.outgoing.evidence}</span>
                <textarea
                  data-testid="release-evidence"
                  rows={4}
                  maxLength={2000}
                  value={evidence}
                  onChange={(e) => setEvidence(e.target.value)}
                  className="w-full rounded-md border border-slate-300 px-3 py-2"
                />
              </label>
              <Button
                type="submit"
                data-testid="propose-release"
                disabled={act.pending || evidence.trim().length < 20}
              >
                {t.outgoing.propose}
              </Button>
            </form>
          )}
        </Card>
      )}

      <Card title={t.outgoing.history}>
        {state.holds.length + state.proposals.length === 0 && (
          <p className="text-sm text-slate-500">{t.outgoing.noHistory}</p>
        )}
        <ul className="divide-y divide-slate-100 text-sm" data-testid="outgoing-history">
          {state.holds.map((h) => (
            <li key={h.id} className="py-2">
              <span className="font-medium">
                {(t.outgoing.holdKind as Record<string, string>)[h.kind] ?? h.kind}
              </span>
              {h.kind === 'MANUAL' && <> · {h.reason}</>} ·{' '}
              <Actor id={h.placedBy} viewerId={profile.id} /> · {when(h.placedAt)}
              {h.releasedAt && (
                <>
                  {' → '}
                  {t.outgoing.decision.APPROVED} <Actor id={h.releasedBy} viewerId={profile.id} /> ·{' '}
                  {when(h.releasedAt)}
                </>
              )}
            </li>
          ))}
          {state.proposals.map((p) => (
            <li key={p.id} className="py-2">
              <span className="font-medium">
                {p.decision
                  ? ((t.outgoing.decision as Record<string, string>)[p.decision] ?? p.decision)
                  : t.outgoing.waitingDecision}
              </span>{' '}
              · {p.evidence} · <Actor id={p.proposedBy} viewerId={profile.id} />
              {p.decidedBy && (
                <>
                  {' → '}
                  <Actor id={p.decidedBy} viewerId={profile.id} />
                </>
              )}
              {p.decisionNote && <> · {p.decisionNote}</>}
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
