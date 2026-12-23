import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { createContext, type ReactNode, useContext, useState } from 'react';
import { useDescribeError, useLocale, useT } from '../i18n/i18n';
import { intlLocale } from '../i18n/locale';
import { shortRef } from '../lib/delivery-labels';
import { hasPermission } from '../lib/permissions';
import {
  type Allocation,
  ALLOCATION_FIELDS,
  type AllocationField,
  allocationFrom,
  suggestedAllocation,
  attemptKeys,
  cashActions,
  type DisbursementChannel,
  DISBURSEMENT_CHANNELS,
  MANUAL_REFUND_REASONS,
  type ManualRefundReason,
  type ProposalInput,
  proposalFrom,
  REFUND_STALE_CODES,
  refundState,
  refundTone,
  requestActions,
  shortNote,
  type Viewer,
} from '../lib/refunds';
import { askStepUp } from '../lib/step-up';
import { useHydrated } from '../lib/use-hydrated';
import {
  type CashRefund,
  type RefundRequest,
  type Result,
  rfApproveRequest,
  rfCancelRequest,
  rfConfirmDisbursement,
  rfEvidenceLink,
  rfProposeCash,
  rfProposeOnline,
  rfRecordDisbursement,
  rfRejectDisbursement,
  rfRejectRequest,
  rfOrderRefunds,
} from '../server/refunds.functions';
import { formatMinor } from '../lib/money';
import {
  EvidenceUpload,
  FIN,
  Money,
  StatusBadge,
  useCurrencyExponents,
  useFinReport,
} from './finance';
import { Alert, Button, TextField } from './ui';

/** Keys of attempts that have not succeeded yet, so closing a form does not lose one. */
const attempts = attemptKeys();

interface Notice {
  ok: boolean;
  text: string;
}

const NoticeContext = createContext<(notice: Notice | null) => void>(() => {});

/**
 * Where an outcome is said when the button that caused it may be gone once the lists reload: what
 * was done, and why a write on a changed record was refused.
 */
export function RefundNotices({ children }: { children: ReactNode }) {
  const [notice, setNotice] = useState<Notice | null>(null);
  return (
    <NoticeContext.Provider value={setNotice}>
      {notice && (
        <div className="sticky top-2 z-10" data-testid="refund-notice">
          {notice.ok ? (
            <p
              role="status"
              className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
            >
              {notice.text}
            </p>
          ) : (
            <Alert>{notice.text}</Alert>
          )}
        </div>
      )}
      {children}
    </NoticeContext.Provider>
  );
}

/**
 * Runs one refund or case write. The same request sent again (after a step-up or a lost
 * connection) carries the same Idempotency-Key. A refusal stays on screen; a recent-sign-in
 * refusal opens the step-up dialog; a "changed meanwhile" refusal reloads the lists.
 */
export function useRefundAct<I extends object, R>(
  name: string,
  send: (input: I, idempotencyKey: string) => Promise<Result<R>>,
  /** The text to show when it was done. */
  done?: (value: R) => string,
  onDone?: () => void,
) {
  const notify = useContext(NoticeContext);
  const t = useT();
  const describe = useDescribeError();
  const client = useQueryClient();
  const hydrated = useHydrated();
  const [error, setError] = useState('');
  const reload = () => void client.invalidateQueries({ queryKey: [FIN] });
  const mutation = useMutation({
    mutationFn: async (input: I) => {
      const signature = JSON.stringify([name, input]);
      return { signature, result: await send(input, attempts.keyFor(signature)) };
    },
    onSuccess: ({ signature, result }) => {
      if (result.ok) {
        attempts.done(signature);
        setError('');
        if (done) notify({ ok: true, text: done(result.value) });
        onDone?.();
        reload();
        return;
      }
      askStepUp(result);
      const text = describe(result.error);
      setError(text);
      if (REFUND_STALE_CODES.has(result.error.code)) {
        notify({ ok: false, text });
        reload();
      }
    },
    onError: () => {
      // The request may have reached the server: show what is there now.
      const text = t.common.unexpected('NETWORK');
      setError(text);
      notify({ ok: false, text });
      reload();
    },
  });
  return {
    error,
    /** No submit while running, or before React can handle the click. */
    busy: !hydrated || mutation.isPending,
    run: (input: I) => {
      if (mutation.isPending) return;
      setError('');
      notify(null);
      mutation.mutate(input);
    },
  };
}

/** A button that opens its own small confirmation form. */
export function ActionPanel({
  id,
  label,
  danger,
  help,
  submitLabel,
  busy,
  error,
  onSubmit,
  onClose,
  children,
}: {
  id: string;
  label: string;
  danger?: boolean;
  help?: string;
  submitLabel: string;
  busy: boolean;
  error: string;
  /** Returns an input error to show, or nothing when the request was sent. */
  onSubmit: () => string | void;
  onClose?: () => void;
  children?: ReactNode;
}) {
  const t = useT();
  const hydrated = useHydrated();
  const [open, setOpen] = useState(false);
  const [localError, setLocalError] = useState('');
  const variant = danger ? 'danger' : 'primary';
  if (!open) {
    return (
      <Button
        variant={variant}
        disabled={!hydrated}
        data-testid={`act-${id}`}
        onClick={() => {
          setLocalError('');
          setOpen(true);
        }}
      >
        {label}
      </Button>
    );
  }
  return (
    <form
      className="w-full max-w-md space-y-2 rounded-md border border-slate-200 p-3 text-start"
      noValidate
      data-testid={`form-${id}`}
      onSubmit={(e) => {
        e.preventDefault();
        setLocalError(onSubmit() ?? '');
      }}
    >
      <p className="text-sm font-medium">{label}</p>
      {help && <p className="text-xs text-slate-600">{help}</p>}
      {children}
      {(localError || error) && <Alert>{localError || error}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" variant={variant} disabled={busy} data-testid={`submit-${id}`}>
          {submitLabel}
        </Button>
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            setOpen(false);
            onClose?.();
          }}
        >
          {t.refunds.common.cancel}
        </Button>
      </div>
    </form>
  );
}

export function RefundStateBadge({ status, method }: { status: string; method: string }) {
  const t = useT();
  const state = refundState(status, method === 'CASH' ? 'CASH' : 'PROVIDER');
  return (
    <span data-refund-state={state}>
      <StatusBadge status={refundTone(state)} label={t.refunds.state[state]} />
    </span>
  );
}

export function RequestStatusBadge({ status }: { status: string }) {
  const t = useT();
  return <StatusBadge status={status} label={t.refunds.requestStatus[status] ?? status} />;
}

export function OrderRef({ orderId, viewer }: { orderId: string; viewer: Viewer }) {
  const label = (
    <bdi dir="ltr" className="font-mono text-xs">
      {shortRef(orderId)}
    </bdi>
  );
  return hasPermission(viewer, 'orders.read') ? (
    <Link to="/orders/$orderId" params={{ orderId }} className="underline">
      {label}
    </Link>
  ) : (
    label
  );
}

export function When({ at }: { at: string }) {
  const locale = useLocale();
  return (
    <span className="text-slate-500">
      {new Intl.DateTimeFormat(intlLocale(locale), {
        dateStyle: 'short',
        timeStyle: 'short',
      }).format(new Date(at))}
    </span>
  );
}

export function Note({ children }: { children: ReactNode }) {
  return (
    <p role="note" className="max-w-sm text-xs text-amber-700">
      {children}
    </p>
  );
}

// ── propose ─────────────────────────────────────────────────────────────────

/** A new proposal, or a retry of a failed refund (which repeats its amount). */
export function ProposeRefundForm({
  method,
  orderId,
  currency,
  exponent,
  retry,
}: {
  method: 'PROVIDER' | 'CASH';
  orderId: string;
  currency: string;
  exponent: number | null | undefined;
  retry?: { refundId: string; amountMinor: string };
}) {
  const t = useT();
  const onlineFn = useServerFn(rfProposeOnline);
  const cashFn = useServerFn(rfProposeCash);
  const [amount, setAmount] = useState('');
  const [reasonCode, setReasonCode] = useState<ManualRefundReason | ''>('');
  const [note, setNote] = useState('');
  const act = useRefundAct(
    'refund.propose',
    (input: ProposalInput, idempotencyKey) => {
      if (input.method === 'CASH') {
        const { method: _method, ...data } = input;
        return cashFn({ data: { ...data, idempotencyKey } });
      }
      const { method: _method, ...data } = input;
      return onlineFn({ data: { ...data, idempotencyKey } });
    },
    () => t.refunds.form.proposed,
    () => {
      setAmount('');
      setNote('');
      setReasonCode('');
    },
  );
  const id = retry ? `retry-${retry.refundId}` : `propose-${method}`;
  const title = retry
    ? t.refunds.form.proposeRetry
    : method === 'CASH'
      ? t.refunds.form.proposeCash
      : t.refunds.form.proposeOnline;
  const unknownDigits = typeof exponent !== 'number';
  return (
    <ActionPanel
      id={id}
      label={title}
      submitLabel={t.refunds.form.submit}
      busy={act.busy}
      error={act.error}
      onSubmit={() => {
        const made = proposalFrom({
          method,
          orderId,
          amount,
          exponent,
          reasonCode,
          note,
          ...(retry ? { retry } : {}),
        });
        if (!made.ok) {
          return {
            amount: unknownDigits ? t.refunds.common.digitsUnknown : t.refunds.form.invalidAmount,
            reason: t.refunds.form.invalidReason,
            note: t.refunds.form.invalidNote,
          }[made.error];
        }
        act.run(made.value);
      }}
    >
      {retry ? (
        <p className="text-sm">
          {t.refunds.form.retryAmount}{' '}
          <Money minor={retry.amountMinor} currency={currency} exponent={exponent} />
        </p>
      ) : (
        <TextField
          label={t.refunds.form.amount(currency)}
          inputMode="decimal"
          dir="ltr"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          data-testid={`${id}-amount`}
        />
      )}
      {method === 'PROVIDER' && (
        <label className="block text-sm">
          <span className="mb-1 block font-medium text-slate-700">{t.refunds.form.reason}</span>
          <select
            className="w-full rounded-md border border-slate-300 px-3 py-2"
            value={reasonCode}
            onChange={(e) => setReasonCode(e.target.value as ManualRefundReason | '')}
            data-testid={`${id}-reason`}
          >
            <option value="">{t.refunds.form.choose}</option>
            {MANUAL_REFUND_REASONS.map((r) => (
              <option key={r} value={r}>
                {t.refunds.reason[r] ?? r}
              </option>
            ))}
          </select>
        </label>
      )}
      <TextField
        label={t.refunds.form.note}
        value={note}
        maxLength={1000}
        onChange={(e) => setNote(e.target.value)}
        data-testid={`${id}-note`}
      />
    </ActionPanel>
  );
}

// ── decide a proposal ───────────────────────────────────────────────────────

export function RequestDecisions({ request, viewer }: { request: RefundRequest; viewer: Viewer }) {
  const t = useT();
  const offers = requestActions(request, viewer);
  return (
    <div className="flex flex-col items-start gap-2">
      {offers.ownProposal && <Note>{t.refunds.decide.ownProposal}</Note>}
      {offers.approve && <ApprovePanel request={request} />}
      {offers.reject && <RejectPanel request={request} />}
      {offers.cancel && <CancelPanel request={request} />}
    </div>
  );
}

function ApprovePanel({ request }: { request: RefundRequest }) {
  const t = useT();
  const approveFn = useServerFn(rfApproveRequest);
  const exponent = useCurrencyExponents().get(request.currency);
  const [note, setNote] = useState('');
  const [allocate, setAllocate] = useState(false);
  const [typed, setTyped] = useState<Partial<Record<AllocationField, string>>>({});
  // A cash overpayment has no allocation, and a retry posts no second liability.
  const mayAllocate = request.method === 'PROVIDER' && !request.supersedesRefundId;
  const act = useRefundAct(
    'refund.approve',
    async (
      input: {
        requestId: string;
        expectedVersion: number;
        note?: string;
        allocation?: Allocation;
      },
      idempotencyKey,
    ) => {
      const result = await approveFn({ data: { ...input, idempotencyKey } });
      // The API says when the allocation is needed (a completed order): show the fields.
      if (!result.ok && result.error.code === 'ALLOCATION_REQUIRED') setAllocate(true);
      return result;
    },
    () => t.refunds.decide.approved,
  );
  return (
    <ActionPanel
      id={`approve-${request.id}`}
      label={t.refunds.decide.approve}
      help={t.refunds.decide.approveHelp}
      submitLabel={t.refunds.decide.confirmApprove}
      busy={act.busy}
      error={act.error}
      onSubmit={() => {
        const allocation = mayAllocate && allocate ? allocationFrom(typed, exponent) : undefined;
        if (allocation === null) {
          return typeof exponent === 'number'
            ? t.refunds.decide.allocationIncomplete
            : t.refunds.common.digitsUnknown;
        }
        act.run({
          requestId: request.id,
          expectedVersion: request.version,
          ...(note.trim() ? { note: note.trim() } : {}),
          ...(allocation ? { allocation } : {}),
        });
      }}
    >
      <p className="text-sm">
        <Money minor={request.amountMinor} currency={request.currency} /> ·{' '}
        {t.refunds.reason[request.reasonCode] ?? request.reasonCode}
      </p>
      <TextField
        label={t.refunds.decide.approveNote}
        value={note}
        maxLength={500}
        onChange={(e) => setNote(e.target.value)}
      />
      {mayAllocate && (
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            checked={allocate}
            onChange={(e) => setAllocate(e.target.checked)}
            data-testid="allocation-toggle"
          />
          {t.refunds.decide.allocationToggle}
        </label>
      )}
      {mayAllocate && allocate && (
        <SuggestedShares
          request={request}
          onUse={(allocation) => {
            if (typeof exponent !== 'number') return;
            setTyped(
              Object.fromEntries(
                ALLOCATION_FIELDS.map((f) => [
                  f,
                  formatMinor(allocation[f], exponent).split(',').join(''),
                ]),
              ),
            );
          }}
        />
      )}
      {mayAllocate && allocate && (
        <fieldset className="space-y-2" data-testid="allocation">
          <p className="text-xs text-slate-600">{t.refunds.decide.allocationHelp}</p>
          {ALLOCATION_FIELDS.map((field) => (
            <TextField
              key={field}
              label={`${t.refunds.decide.allocation[field]} (${request.currency})`}
              inputMode="decimal"
              dir="ltr"
              value={typed[field] ?? ''}
              onChange={(e) => setTyped((now) => ({ ...now, [field]: e.target.value }))}
              data-testid={`allocation-${field}`}
            />
          ))}
        </fieldset>
      )}
    </ActionPanel>
  );
}

/**
 * When the proposal is exactly what a discounted line cost the customer, the server's split of that
 * line can fill the fields. The person still reads them and approves (D-032 is open).
 */
function SuggestedShares({
  request,
  onUse,
}: {
  request: RefundRequest;
  onUse: (allocation: Allocation) => void;
}) {
  const t = useT();
  const refundsFn = useServerFn(rfOrderRefunds);
  const refunds = useFinReport(
    ['order-refunds', request.orderId],
    () => refundsFn({ data: { orderId: request.orderId } }),
    true,
  );
  const match = suggestedAllocation(refunds.data?.lineSuggestions ?? [], request.amountMinor);
  if (!match) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      className="border border-slate-300"
      data-testid="use-suggestion"
      onClick={() => onUse(match)}
    >
      {t.promotions.suggestion.use}
    </Button>
  );
}

function RejectPanel({ request }: { request: RefundRequest }) {
  const t = useT();
  const rejectFn = useServerFn(rfRejectRequest);
  const [note, setNote] = useState('');
  const act = useRefundAct(
    'refund.reject',
    (input: { requestId: string; expectedVersion: number; note: string }, idempotencyKey) =>
      rejectFn({ data: { ...input, idempotencyKey } }),
    () => t.refunds.decide.rejected,
  );
  return (
    <ActionPanel
      id={`reject-${request.id}`}
      label={t.refunds.decide.reject}
      danger
      submitLabel={t.refunds.decide.confirmReject}
      busy={act.busy}
      error={act.error}
      onSubmit={() => {
        const text = shortNote(note);
        if (!text) return t.refunds.decide.noteInvalid;
        act.run({ requestId: request.id, expectedVersion: request.version, note: text });
      }}
    >
      <TextField
        label={t.refunds.decide.rejectNote}
        value={note}
        maxLength={500}
        onChange={(e) => setNote(e.target.value)}
        data-testid={`reject-${request.id}-note`}
      />
    </ActionPanel>
  );
}

function CancelPanel({ request }: { request: RefundRequest }) {
  const t = useT();
  const cancelFn = useServerFn(rfCancelRequest);
  const act = useRefundAct(
    'refund.cancel',
    (input: { requestId: string; expectedVersion: number }, idempotencyKey) =>
      cancelFn({ data: { ...input, idempotencyKey } }),
    () => t.refunds.decide.cancelled,
  );
  return (
    <ActionPanel
      id={`cancel-${request.id}`}
      label={t.refunds.decide.cancelProposal}
      danger
      help={t.refunds.decide.cancelHelp}
      submitLabel={t.refunds.decide.confirmCancel}
      busy={act.busy}
      error={act.error}
      onSubmit={() => act.run({ requestId: request.id, expectedVersion: request.version })}
    />
  );
}

// ── pay a cash refund ───────────────────────────────────────────────────────

export function CashRefundActions({
  refund,
  viewer,
  retried,
}: {
  refund: CashRefund;
  viewer: Viewer;
  /** A retry of this failed refund exists or is waiting. */
  retried: boolean;
}) {
  const t = useT();
  const exponent = useCurrencyExponents().get(refund.currency);
  const offers = cashActions(refund, viewer, retried);
  const d = refund.disbursement;
  return (
    <div className="flex flex-col items-start gap-2">
      {offers.record && <RecordPanel refund={refund} />}
      {offers.evidence && d && <EvidenceButton disbursementId={d.id} />}
      {offers.ownRecord && <Note>{t.refunds.cash.ownRecord}</Note>}
      {offers.confirm && d && <ConfirmPanel refund={refund} />}
      {offers.reject && d && <RejectPaymentPanel refund={refund} />}
      {offers.retry && (
        <ProposeRefundForm
          method="CASH"
          orderId={refund.orderId}
          currency={refund.currency}
          exponent={exponent}
          retry={{ refundId: refund.refundId, amountMinor: refund.amountMinor }}
        />
      )}
    </div>
  );
}

function RecordPanel({ refund }: { refund: CashRefund }) {
  const t = useT();
  const recordFn = useServerFn(rfRecordDisbursement);
  const [channel, setChannel] = useState<DisbursementChannel | ''>('');
  const [evidenceFileId, setEvidenceFileId] = useState<string | null>(null);
  const act = useRefundAct(
    'refund.disbursement',
    (
      input: { refundId: string; channel: DisbursementChannel; evidenceFileId: string },
      idempotencyKey,
    ) => recordFn({ data: { ...input, idempotencyKey } }),
    () => t.refunds.cash.recorded,
  );
  return (
    <ActionPanel
      id={`record-${refund.refundId}`}
      label={t.refunds.cash.record}
      help={t.refunds.cash.recordHelp}
      submitLabel={t.refunds.cash.submitRecord}
      busy={act.busy}
      error={act.error}
      // The closed form forgets its upload, so it must not stay selected here.
      onClose={() => setEvidenceFileId(null)}
      onSubmit={() => {
        if (!channel) return t.refunds.cash.channelRequired;
        if (!evidenceFileId) return t.refunds.cash.evidenceRequired;
        act.run({ refundId: refund.refundId, channel, evidenceFileId });
      }}
    >
      <fieldset className="space-y-1 text-sm">
        <legend className="font-medium">{t.refunds.cash.channel}</legend>
        {DISBURSEMENT_CHANNELS.map((c) => (
          <label key={c} className="flex items-center gap-2">
            <input
              type="radio"
              name={`channel-${refund.refundId}`}
              value={c}
              checked={channel === c}
              onChange={() => setChannel(c)}
            />
            {t.refunds.channel[c]}
          </label>
        ))}
      </fieldset>
      {channel && (
        <p className="text-sm font-semibold" data-testid="to-pay">
          {t.refunds.cash.toPay}:{' '}
          {/* Both figures come from the API: a handover is rounded up, a transfer is exact. */}
          <Money
            minor={channel === 'CASH_HANDOVER' ? refund.cashHandoverMinor : refund.amountMinor}
            currency={refund.currency}
          />
        </p>
      )}
      <EvidenceUpload purpose="REFUND_EVIDENCE" required onChange={setEvidenceFileId} />
    </ActionPanel>
  );
}

function ConfirmPanel({ refund }: { refund: CashRefund }) {
  const t = useT();
  const confirmFn = useServerFn(rfConfirmDisbursement);
  const d = refund.disbursement!;
  const act = useRefundAct(
    'disbursement.confirm',
    (input: { disbursementId: string; expectedVersion: number }, idempotencyKey) =>
      confirmFn({ data: { ...input, idempotencyKey } }),
    () => t.refunds.cash.confirmed,
  );
  return (
    <ActionPanel
      id={`confirm-${refund.refundId}`}
      label={t.refunds.cash.confirm}
      help={t.refunds.cash.confirmHelp}
      submitLabel={t.refunds.cash.confirmSubmit}
      busy={act.busy}
      error={act.error}
      onSubmit={() => act.run({ disbursementId: d.id, expectedVersion: d.version })}
    >
      <p className="text-sm">
        {t.refunds.channel[d.channel] ?? d.channel}:{' '}
        <Money minor={d.paidMinor} currency={d.currency} />
      </p>
    </ActionPanel>
  );
}

function RejectPaymentPanel({ refund }: { refund: CashRefund }) {
  const t = useT();
  const rejectFn = useServerFn(rfRejectDisbursement);
  const d = refund.disbursement!;
  const [reason, setReason] = useState('');
  const act = useRefundAct(
    'disbursement.reject',
    (input: { disbursementId: string; expectedVersion: number; reason: string }, idempotencyKey) =>
      rejectFn({ data: { ...input, idempotencyKey } }),
    () => t.refunds.cash.rejected,
  );
  return (
    <ActionPanel
      id={`reject-payment-${refund.refundId}`}
      label={t.refunds.cash.reject}
      danger
      help={t.refunds.cash.rejectHelp}
      submitLabel={t.refunds.cash.rejectSubmit}
      busy={act.busy}
      error={act.error}
      onSubmit={() => {
        const text = shortNote(reason);
        if (!text) return t.refunds.decide.noteInvalid;
        act.run({ disbursementId: d.id, expectedVersion: d.version, reason: text });
      }}
    >
      <TextField
        label={t.refunds.cash.rejectReason}
        value={reason}
        maxLength={500}
        onChange={(e) => setReason(e.target.value)}
      />
    </ActionPanel>
  );
}

/** Opens the proof through a fresh 5-minute signed link (audited by the API). */
function EvidenceButton({ disbursementId }: { disbursementId: string }) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const linkFn = useServerFn(rfEvidenceLink);
  const open = useMutation({
    mutationFn: () => linkFn({ data: { disbursementId } }),
    onSuccess: (r) => {
      if (r.ok) window.open(r.value.url, '_blank', 'noopener');
    },
  });
  return (
    <div className="space-y-1">
      <Button variant="ghost" disabled={!hydrated || open.isPending} onClick={() => open.mutate()}>
        {t.refunds.cash.openEvidence}
      </Button>
      {open.data && !open.data.ok && <Alert>{describe(open.data.error)}</Alert>}
      {open.isError && <Alert>{t.common.unexpected('NETWORK')}</Alert>}
    </div>
  );
}
