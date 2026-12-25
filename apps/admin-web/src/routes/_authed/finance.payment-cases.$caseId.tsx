import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import {
  Actor,
  Field,
  Money,
  ReportState,
  StatusBadge,
  useCurrencyExponents,
  useFinReport,
} from '../../components/finance';
import {
  ActionPanel,
  Note,
  OrderRef,
  ProposeRefundForm,
  RefundNotices,
  RefundStateBadge,
  useRefundAct,
  When,
} from '../../components/refunds';
import { BackLink, Card, StatusTag } from '../../components/ui';
import { useT } from '../../i18n/i18n';
import { hasPermission } from '../../lib/permissions';
import {
  caseActions,
  caseOffersRetry,
  type EvidenceEntry,
  evidenceEntries,
  hasRetry,
  shortNote,
  type Viewer,
} from '../../lib/refunds';
import {
  type PaymentCaseDetail,
  rfApproveResolution,
  rfCase,
  rfProposeNotFound,
  rfRecheckCase,
  rfRejectResolution,
  rfRequests,
} from '../../server/refunds.functions';

/**
 * One reconciliation case (T-WEB-016, ADR-0036 §7.3, §7.4): what was seen, and the only things a
 * person may do. Ask the provider again, or, with a second person, declare that the provider never
 * had it. Nothing here records money as moved.
 */
export const Route = createFileRoute('/_authed/finance/payment-cases/$caseId')({
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'payments.read')) throw redirect({ to: '/' });
  },
  component: PaymentCasePage,
});

function PaymentCasePage() {
  const t = useT();
  const { caseId } = Route.useParams();
  const { profile } = Route.useRouteContext();
  const caseFn = useServerFn(rfCase);
  const detail = useFinReport(['payment-case', caseId], () => caseFn({ data: { caseId } }), true);
  return (
    <RefundNotices>
      <div className="space-y-5">
        <BackLink to="/finance/payment-cases" label={t.refunds.cases.back} />
        <ReportState report={detail} />
        {detail.data && <CaseDetail c={detail.data} viewer={profile} />}
      </div>
    </RefundNotices>
  );
}

function CaseDetail({ c, viewer }: { c: PaymentCaseDetail; viewer: Viewer }) {
  const t = useT();
  const currency = c.payment?.currency;
  const money = (minor: string) =>
    currency ? <Money minor={minor} currency={currency} /> : <bdi dir="ltr">{minor}</bdi>;
  const refundsOfOrder = c.orderId ? (
    <Link to="/finance/refunds" search={{ orderId: c.orderId }} className="link">
      {t.refunds.cases.refundsOfOrder}
    </Link>
  ) : null;
  const resolved =
    c.resolutionEvidence && typeof c.resolutionEvidence === 'object'
      ? // A provider snapshot has no type of its own: it is what a check saw.
        evidenceEntries({ type: 'CHECK', ...c.resolutionEvidence })
      : [];
  return (
    <>
      <Card title={t.refunds.cases.kind[c.kind] ?? c.kind}>
        <div className="space-y-3" data-testid="case-detail">
          <p>
            <StatusBadge status={c.status} label={t.refunds.cases.status[c.status] ?? c.status} />
          </p>
          <dl className="grid gap-3 sm:grid-cols-3">
            <Field label={t.refunds.cases.subjectLabel}>
              {t.refunds.cases.subject[c.subjectType] ?? c.subjectType}
            </Field>
            {c.orderId && (
              <Field label={t.refunds.common.order}>
                <OrderRef orderId={c.orderId} orderNumber={c.orderNumber!} viewer={viewer} />
              </Field>
            )}
            <Field label={t.refunds.cases.firstSeen}>
              <When at={c.firstSeenAt} />
            </Field>
            <Field label={t.refunds.cases.checks}>
              <bdi>{c.checkCount}</bdi>
            </Field>
            {c.status !== 'RESOLVED' && (
              <Field label={t.refunds.cases.nextCheck}>
                <When at={c.nextCheckAt} />
              </Field>
            )}
            {c.escalatedAt && (
              <Field label={t.refunds.cases.escalated}>
                <When at={c.escalatedAt} />
              </Field>
            )}
            {c.proposedBy && (
              <Field label={t.refunds.cases.proposedBy}>
                <Actor id={c.proposedBy} viewerId={viewer.id} />
              </Field>
            )}
            {c.resolution && (
              <Field label={t.refunds.cases.resolution}>
                {t.refunds.cases.resolutions[c.resolution] ?? c.resolution}
              </Field>
            )}
            {c.resolvedBy && (
              <Field label={t.refunds.cases.resolvedBy}>
                <Actor id={c.resolvedBy} viewerId={viewer.id} />
              </Field>
            )}
          </dl>
          <p className="ws-body-sm">{refundsOfOrder}</p>
        </div>
      </Card>

      <Card title={t.refunds.cases.money}>
        <dl className="grid gap-3 sm:grid-cols-3">
          {c.payment && (
            <>
              <Field label={t.refunds.cases.paymentState}>
                {t.refunds.cases.paymentStatus[c.payment.status] ?? c.payment.status}
              </Field>
              <Field label={t.refunds.cases.expected}>{money(c.payment.expectedMinor)}</Field>
              <Field label={t.refunds.cases.captured}>{money(c.payment.capturedMinor)}</Field>
            </>
          )}
          {c.attempt && (
            <>
              <Field label={t.refunds.cases.attemptState}>
                <span data-testid="attempt-state" data-status={c.attempt.status}>
                  <StatusTag status={c.attempt.status}>
                    {t.refunds.cases.attemptStatus[c.attempt.status] ?? c.attempt.status}
                  </StatusTag>
                </span>
              </Field>
              <Field label={t.refunds.cases.attemptAmount}>{money(c.attempt.amountMinor)}</Field>
              <Field label={t.refunds.cases.reserved}>{money(c.attempt.refundReservedMinor)}</Field>
              <Field label={t.refunds.cases.refunded}>{money(c.attempt.refundedMinor)}</Field>
              <Field label={t.refunds.cases.provider}>
                <bdi dir="ltr">{c.attempt.providerKey}</bdi>
              </Field>
              <Ref label={t.refunds.cases.sessionRef} value={c.attempt.providerSessionRef} />
              <Ref label={t.refunds.cases.paymentRef} value={c.attempt.providerPaymentRef} />
            </>
          )}
          {c.refund && (
            <>
              <Field label={t.refunds.cases.refundState}>
                <RefundStateBadge status={c.refund.status} method="PROVIDER" />
              </Field>
              <Field label={t.refunds.cases.refundAmount}>{money(c.refund.amountMinor)}</Field>
              <Ref label={t.refunds.cases.refundRef} value={c.refund.providerRefundRef} />
            </>
          )}
        </dl>
      </Card>

      <Card title={t.refunds.cases.evidence}>
        <EvidenceList entries={evidenceEntries(c.evidence)} currency={currency} />
        {resolved.length > 0 && (
          <div className="mt-4">
            <h3 className="mb-2 ws-body-sm font-semibold">{t.refunds.cases.resolutionEvidence}</h3>
            <EvidenceList entries={resolved} currency={currency} />
          </div>
        )}
      </Card>

      <CaseActions c={c} viewer={viewer} />
      {caseOffersRetry(c, viewer) && <Retry c={c} />}
    </>
  );
}

function Ref({ label, value }: { label: string; value: string | null }) {
  if (!value) return null;
  return (
    <Field label={label}>
      <bdi dir="ltr" className="break-all font-mono ws-caption">
        {value}
      </bdi>
    </Field>
  );
}

/** The evidence in words; provider codes and references are shown as the codes they are. */
function EvidenceList({
  entries,
  currency,
}: {
  entries: EvidenceEntry[];
  currency: string | undefined;
}) {
  const t = useT();
  const known = useCurrencyExponents();
  if (entries.length === 0) {
    return <p className="ws-body-sm text-text-muted">{t.refunds.cases.noEvidence}</p>;
  }
  const amount = (minor: string, of: string | undefined) => {
    const code = of ?? currency;
    return code ? (
      <Money minor={minor} currency={code} exponent={known.get(code)} />
    ) : (
      <bdi dir="ltr">{minor}</bdi>
    );
  };
  return (
    <ol className="space-y-2 ws-body-sm" data-testid="case-evidence">
      {entries.map((e, n) => (
        <li key={n}>
          {e.at && (
            <>
              <When at={e.at} />
              {' · '}
            </>
          )}
          {t.refunds.cases.evidenceType[e.type] ?? t.refunds.cases.evidenceType['OTHER']}
          {e.source && t.refunds.cases.source[e.source] && ` (${t.refunds.cases.source[e.source]})`}
          {e.result && ` · ${t.refunds.cases.result[e.result] ?? e.result}`}
          {(e.status || e.reason) && (
            <>
              {' · '}
              {t.refunds.cases.code}:{' '}
              <bdi dir="ltr" className="font-mono ws-caption">
                {[e.status, e.reason].filter(Boolean).join(' · ')}
              </bdi>
            </>
          )}
          {e.ref && (
            <>
              {' · '}
              {t.refunds.cases.reference}:{' '}
              <bdi dir="ltr" className="break-all font-mono ws-caption">
                {e.ref}
              </bdi>
            </>
          )}
          {e.amountMinor && (
            <>
              {' · '}
              {amount(e.amountMinor, e.currency)}
            </>
          )}
          {e.recordedAmountMinor && (
            <>
              {' · '}
              {t.refunds.cases.heldAmount}: {amount(e.recordedAmountMinor, e.recordedCurrency)}
            </>
          )}
        </li>
      ))}
    </ol>
  );
}

function CaseActions({ c, viewer }: { c: PaymentCaseDetail; viewer: Viewer }) {
  const t = useT();
  const offers = caseActions(c, viewer);
  const nothing =
    !offers.recheck &&
    !offers.proposeNotFound &&
    !offers.approve &&
    !offers.reject &&
    !offers.ownProposal;
  if (nothing) return null;
  return (
    <Card title={t.refunds.common.actions}>
      <div className="flex flex-col items-start gap-3" data-testid="case-actions">
        {offers.recheck && <Recheck c={c} />}
        {offers.proposeNotFound && <ProposeNotFound c={c} />}
        {offers.ownProposal && <Note>{t.refunds.cases.ownProposal}</Note>}
        {offers.approve && <ApproveResolution c={c} />}
        {offers.reject && <RejectResolution c={c} />}
      </div>
    </Card>
  );
}

function Recheck({ c }: { c: PaymentCaseDetail }) {
  const t = useT();
  const recheckFn = useServerFn(rfRecheckCase);
  const act = useRefundAct(
    'case.recheck',
    (input: { caseId: string }) => recheckFn({ data: input }),
    (value) =>
      `${t.refunds.cases.rechecked} ${t.refunds.cases.result[value.result] ?? value.result}`,
  );
  return (
    <ActionPanel
      id="recheck"
      label={t.refunds.cases.recheck}
      help={t.refunds.cases.recheckHelp}
      submitLabel={t.refunds.common.send}
      busy={act.busy}
      error={act.error}
      onSubmit={() => act.run({ caseId: c.id })}
    />
  );
}

function ProposeNotFound({ c }: { c: PaymentCaseDetail }) {
  const t = useT();
  const proposeFn = useServerFn(rfProposeNotFound);
  const [note, setNote] = useState('');
  const act = useRefundAct(
    'case.propose',
    (input: { caseId: string; expectedVersion: number; note: string }, idempotencyKey) =>
      proposeFn({ data: { ...input, idempotencyKey } }),
    () => t.refunds.cases.proposed,
  );
  return (
    <ActionPanel
      id="propose-not-found"
      label={t.refunds.cases.proposeNotFound}
      help={t.refunds.cases.proposeHelp}
      submitLabel={t.refunds.common.send}
      busy={act.busy}
      error={act.error}
      onSubmit={() => {
        const text = shortNote(note);
        if (!text) return t.refunds.decide.noteInvalid;
        act.run({ caseId: c.id, expectedVersion: c.version, note: text });
      }}
    >
      <NoteField label={t.refunds.cases.proposalNote} value={note} onChange={setNote} />
    </ActionPanel>
  );
}

function ApproveResolution({ c }: { c: PaymentCaseDetail }) {
  const t = useT();
  const approveFn = useServerFn(rfApproveResolution);
  const [note, setNote] = useState('');
  const act = useRefundAct(
    'case.approve',
    (input: { caseId: string; expectedVersion: number; note?: string }, idempotencyKey) =>
      approveFn({ data: { ...input, idempotencyKey } }),
    () => t.refunds.cases.approved,
  );
  return (
    <ActionPanel
      id="approve-resolution"
      label={t.refunds.cases.approve}
      danger
      help={t.refunds.cases.approveHelp}
      submitLabel={t.refunds.cases.approve}
      busy={act.busy}
      error={act.error}
      onSubmit={() =>
        act.run({
          caseId: c.id,
          expectedVersion: c.version,
          ...(note.trim() ? { note: note.trim() } : {}),
        })
      }
    >
      <NoteField label={t.refunds.cases.approveNote} value={note} onChange={setNote} />
    </ActionPanel>
  );
}

function RejectResolution({ c }: { c: PaymentCaseDetail }) {
  const t = useT();
  const rejectFn = useServerFn(rfRejectResolution);
  const [note, setNote] = useState('');
  const act = useRefundAct(
    'case.reject',
    (input: { caseId: string; expectedVersion: number; note: string }, idempotencyKey) =>
      rejectFn({ data: { ...input, idempotencyKey } }),
    () => t.refunds.cases.rejected,
  );
  return (
    <ActionPanel
      id="reject-resolution"
      label={t.refunds.cases.reject}
      submitLabel={t.refunds.cases.reject}
      busy={act.busy}
      error={act.error}
      onSubmit={() => {
        const text = shortNote(note);
        if (!text) return t.refunds.decide.noteInvalid;
        act.run({ caseId: c.id, expectedVersion: c.version, note: text });
      }}
    >
      <NoteField label={t.refunds.cases.rejectNote} value={note} onChange={setNote} />
    </ActionPanel>
  );
}

function NoteField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="ws-field">
      <span className="ws-field__label">{label}</span>
      <textarea
        className="ws-input"
        rows={2}
        maxLength={500}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

/** A failed refund stays owed: propose it again for the same amount (four eyes, as any refund). */
function Retry({ c }: { c: PaymentCaseDetail }) {
  const requestsFn = useServerFn(rfRequests);
  const exponents = useCurrencyExponents();
  const orderId = c.orderId;
  const requests = useFinReport(
    ['refund-requests', undefined, orderId],
    () => requestsFn({ data: { orderId: orderId! } }),
    Boolean(orderId),
  );
  if (!orderId || !c.refund || !c.payment) return null;
  if (!requests.data) return <ReportState report={requests} />;
  if (hasRetry(c.refund.id, [], requests.data.items)) return null;
  return (
    <ProposeRefundForm
      method="PROVIDER"
      orderId={orderId}
      currency={c.payment.currency}
      exponent={exponents.get(c.payment.currency)}
      retry={{ refundId: c.refund.id, amountMinor: c.refund.amountMinor }}
    />
  );
}
