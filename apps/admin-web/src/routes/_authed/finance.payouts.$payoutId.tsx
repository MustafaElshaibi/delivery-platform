import { BackLink, Loading } from '../../components/ui';
import { useFormatTime } from '../../components/support';
import { useMutation, useQuery } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import {
  Actor,
  ActionButton,
  Alert,
  Button,
  Card,
  Field,
  FIN,
  IdRef,
  PartyRef,
  Money,
  StatusBadge,
} from '../../components/finance';
import { useDescribeError, useT } from '../../i18n/i18n';
import { payoutActions } from '../../lib/finance';
import { hasPermission } from '../../lib/permissions';
import { finPayout, finReturnEvidence, type Payout } from '../../server/finance.functions';

export const Route = createFileRoute('/_authed/finance/payouts/$payoutId')({
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'settlements.read')) throw redirect({ to: '/' });
  },
  component: PayoutDetail,
});

function PayoutDetail() {
  const formatTime = useFormatTime();
  const t = useT();
  const describe = useDescribeError();
  const { payoutId } = Route.useParams();
  const { profile } = Route.useRouteContext();
  const fetchOne = useServerFn(finPayout);
  const query = useQuery({
    queryKey: [FIN, 'payout', payoutId],
    queryFn: () => fetchOne({ data: { payoutId } }),
    staleTime: 0,
  });
  if (query.isPending) return <Loading>{t.finance.common.loading}</Loading>;
  if (!query.data?.ok) {
    return (
      <div className="space-y-3">
        <Alert>{query.data ? describe(query.data.error) : t.finance.common.notFound}</Alert>
        <BackLink to="/finance/payouts" label={t.finance.common.back} />
      </div>
    );
  }
  const p = query.data.value;
  return (
    <div className="space-y-5">
      <BackLink to="/finance/payouts" label={t.finance.common.back} />
      <Card>
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="ws-title">{t.finance.method[p.method] ?? p.method}</h2>
          <StatusBadge status={p.status} label={t.finance.payoutStatus[p.status] ?? p.status} />
          <span className="ws-title" data-testid="payout-amount">
            <Money minor={p.amountMinor} currency={p.currency} />
          </span>
        </div>
        {p.status === 'UNKNOWN' && (
          <div className="mt-3" data-testid="unknown-banner">
            <Alert>{t.finance.payouts.unknownBanner}</Alert>
          </div>
        )}
        <dl className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Field label={t.finance.common.party}>
            <PartyRef id={p.partyId} name={p.partyName} />
          </Field>
          <Field label={t.finance.payouts.maskedDestination}>
            <bdi dir="ltr">
              {p.maskedDestination} (v{p.destinationVersion})
            </bdi>
          </Field>
          <Field label={t.finance.payouts.preparedBy}>
            <Actor id={p.preparedBy} viewerId={profile.id} />
          </Field>
          <Field label={t.finance.payouts.approvedBy}>
            <Actor id={p.approvedBy} viewerId={profile.id} />
          </Field>
          <Field label={t.finance.payouts.executedBy}>
            <Actor id={p.executedBy} viewerId={profile.id} />
          </Field>
          <Field label={t.finance.payouts.confirmedBy}>
            <Actor id={p.confirmedBy} viewerId={profile.id} />
          </Field>
          {p.expiresAt && p.status === 'PREPARED' && (
            <Field label={t.finance.payouts.expires}>
              <bdi>{formatTime(p.expiresAt)}</bdi>
            </Field>
          )}
          {p.externalReference && (
            <Field label={t.finance.payouts.externalReference}>
              <bdi dir="ltr">{p.externalReference}</bdi>
            </Field>
          )}
          {p.evidenceReference && (
            <Field label={t.finance.payouts.evidenceReference}>
              <bdi dir="ltr">{p.evidenceReference}</bdi>
            </Field>
          )}
          {p.providerRef && (
            <Field label={t.finance.payouts.provider}>
              <bdi dir="ltr">{p.providerRef}</bdi>
            </Field>
          )}
          {p.feeMinor && (
            <Field label={t.finance.payouts.fee}>
              <Money minor={p.feeMinor} currency={p.currency} />
            </Field>
          )}
          {p.closeReason && <Field label={t.finance.payouts.close}>{p.closeReason}</Field>}
          {p.retryOfPayoutId && (
            <Field label={t.finance.payouts.retryOf}>
              <Link
                to="/finance/payouts/$payoutId"
                params={{ payoutId: p.retryOfPayoutId }}
                className="link"
              >
                <IdRef id={p.retryOfPayoutId} />
              </Link>
            </Field>
          )}
        </dl>
        <div className="mt-4">
          <h3 className="mb-2 ws-body-sm font-medium">{t.finance.payouts.allocations}</h3>
          <ul className="space-y-1 ws-body-sm" data-testid="allocations">
            {p.allocations.map((a) => (
              <li key={a.statementId} className="flex flex-wrap gap-3">
                <Link
                  to="/finance/statements/$statementId"
                  params={{ statementId: a.statementId }}
                  className="link"
                >
                  <bdi dir="ltr" className="font-mono ws-caption">
                    {a.statementId.slice(0, 8)}
                  </bdi>
                </Link>
                <Money minor={a.amountMinor} currency={p.currency} />
              </li>
            ))}
          </ul>
        </div>
      </Card>
      <Actions payout={p} viewerId={profile.id} permissions={profile.permissions} />
      {p.cases.length > 0 && <CasesCard payout={p} />}
    </div>
  );
}

function Actions({
  payout: p,
  viewerId,
  permissions,
}: {
  payout: Payout;
  viewerId: string;
  permissions: string[];
}) {
  const t = useT();
  const has = (permission: string) => permissions.includes(permission);
  // A proposed return lives on its case; the payout itself carries it only once approved.
  const returnCase = p.cases.find((c) => c.kind === 'RETURN_REPORTED' && c.proposedBy);
  const returnPending = p.status === 'SUCCEEDED' && returnCase?.status === 'OPEN';
  const baseActions = payoutActions(p.status, p.method).filter(
    (a) => !(returnPending && a.action === 'payout.returnPropose'),
  );
  if (returnPending && has('payouts.reconcile')) {
    baseActions.push({
      action: 'payout.returnApprove',
      permission: 'payouts.reconcile',
      kind: 'plain',
    });
  }
  const actions = baseActions.filter(
    (a) => has(a.permission) && (!a.alsoPermission || has(a.alsoPermission)),
  );
  // Only the proposer of the open case of the matching kind may not approve it.
  const openProposer = (kind: string) =>
    p.cases.filter((c) => c.kind === kind && c.status === 'OPEN').map((c) => c.proposedBy);
  const first = (a: (typeof actions)[number]) =>
    a.firstActor === 'preparedBy'
      ? p.preparedBy
      : a.firstActor === 'executedBy'
        ? p.executedBy
        : undefined;
  return (
    <Card title={t.finance.statements.actions}>
      {p.status === 'APPROVED' && p.method !== 'PROVIDER' && (
        <p className="mb-3 ws-body-sm text-text-muted">{t.finance.payouts.manualNote}</p>
      )}
      {p.status === 'PROCESSING' && p.method !== 'PROVIDER' && p.executedBy === viewerId && (
        <p className="mb-3 ws-body-sm text-text-muted" data-testid="waiting-confirm">
          {t.finance.payouts.waitingConfirm}
        </p>
      )}
      {actions.length === 0 ? (
        <p className="ws-body-sm text-text-muted">{t.finance.statements.noActions}</p>
      ) : (
        <div className="flex flex-wrap items-start gap-3">
          {actions.map((a) => (
            <ActionButton
              key={a.action}
              spec={a}
              viewerId={viewerId}
              currency={p.currency}
              target={{
                id: p.id,
                version: p.version,
                approvalHash: p.approvalHash,
                firstActorId: first(a),
              }}
              extraBlockedBy={
                a.action === 'payout.notFoundApprove'
                  ? openProposer('NOT_FOUND_PROPOSED')
                  : a.action === 'payout.returnApprove'
                    ? openProposer('RETURN_REPORTED')
                    : undefined
              }
            />
          ))}
        </div>
      )}
      {returnCase && has('payouts.reconcile') && <EvidenceLink payoutId={p.id} />}
    </Card>
  );
}

function EvidenceLink({ payoutId }: { payoutId: string }) {
  const t = useT();
  const describe = useDescribeError();
  const fetchFn = useServerFn(finReturnEvidence);
  const open = useMutation({
    meta: { quiet: true },
    mutationFn: () => fetchFn({ data: { payoutId } }),
    onSuccess: (r) => {
      if (r.ok) window.open(r.value.url, '_blank', 'noopener');
    },
  });
  return (
    <div className="mt-3 space-y-2">
      <Button variant="ghost" onClick={() => open.mutate()}>
        {t.finance.payouts.openEvidence}
      </Button>
      {open.data && !open.data.ok && <Alert>{describe(open.data.error)}</Alert>}
    </div>
  );
}

function CasesCard({ payout }: { payout: Payout }) {
  const t = useT();
  return (
    <Card title={t.finance.payouts.cases}>
      <ul className="space-y-2 ws-body-sm" data-testid="payout-cases">
        {payout.cases.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center gap-3">
            <span>{t.finance.caseKind[c.kind] ?? c.kind}</span>
            <span className="text-text-muted">
              {t.finance.cases.checks}: {c.checks}
            </span>
            {c.escalatedAt && (
              <span className="ws-badge ws-badge--danger">{t.finance.cases.escalated}</span>
            )}
            {c.observedAmountMinor && c.observedCurrency && (
              <span>
                {t.finance.cases.observed}:{' '}
                <Money minor={c.observedAmountMinor} currency={c.observedCurrency} />
              </span>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}
