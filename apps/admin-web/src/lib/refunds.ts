/**
 * Refunds and payment reconciliation cases (T-WEB-016). Pure functions: the wording of every
 * state, which actions a person may be offered, and the request bodies. The API enforces all of
 * it (permissions, four eyes, limits, state); this only decides what to show.
 */
import { amountToMinor, sameActor } from './finance';
import { toMinor } from './money';

/** The reasons of a manual (online) refund proposal; the API validates the same list. */
export const MANUAL_REFUND_REASONS = [
  'ITEM_MISSING',
  'ITEM_DAMAGED',
  'WRONG_ITEM',
  'QUALITY_COMPLAINT',
  'LATE_DELIVERY',
  'FULFILMENT_FAILED',
  'DUPLICATE_CHARGE_REVIEW',
  'GOODWILL',
  'OTHER',
] as const;
export type ManualRefundReason = (typeof MANUAL_REFUND_REASONS)[number];

export const REQUEST_STATUSES = ['PROPOSED', 'APPROVED', 'REJECTED', 'CANCELLED'] as const;
export const CASH_REFUND_STATUSES = ['REQUESTED', 'PROCESSING', 'SUCCEEDED', 'FAILED'] as const;
export const DISBURSEMENT_CHANNELS = ['CASH_HANDOVER', 'BANK_TRANSFER'] as const;
export type DisbursementChannel = (typeof DISBURSEMENT_CHANNELS)[number];
export const CASE_STATUSES = ['OPEN', 'ESCALATED', 'RESOLUTION_PROPOSED', 'RESOLVED'] as const;
export const CASE_KINDS = [
  'REFUND_PENDING_S4',
  'ATTEMPT_CREATE_UNKNOWN',
  'ATTEMPT_UNKNOWN',
  'REFUND_UNKNOWN',
  'UNAPPLIED_CAPTURE',
  'AMOUNT_MISMATCH',
  'STATE_CONFLICT',
  'WEBHOOK_UNMATCHED',
  'REFUND_FAILED',
  'REFUND_FAILED_AFTER_SUCCESS',
  'FEE_CURRENCY_MISMATCH',
  'FEE_NOT_REPORTED',
  'PROVIDER_DISPUTE',
] as const;

/** `newest` is the default; `queue` is what is not resolved, the longest known first. */
export const CASE_SORTS = ['newest', 'queue'] as const;

export interface Viewer {
  id: string;
  permissions: string[];
}

const can = (viewer: Viewer, permission: string) => viewer.permissions.includes(permission);

// ── refund state ──────────────────────────────────────────────────────────────

export type RefundState =
  'requested' | 'awaitingPayout' | 'beingConfirmed' | 'refunded' | 'failed' | 'other';

/**
 * How a refund's state reads. Only SUCCEEDED is "refunded"; a refund that is being processed or
 * whose outcome is not known is "being confirmed", never more.
 */
export function refundState(status: string, method: 'CASH' | 'PROVIDER'): RefundState {
  switch (status) {
    case 'REQUESTED':
      return method === 'CASH' ? 'awaitingPayout' : 'requested';
    case 'PROCESSING':
    case 'UNKNOWN':
      return 'beingConfirmed';
    case 'SUCCEEDED':
      return 'refunded';
    case 'FAILED':
      return 'failed';
    default:
      return 'other';
  }
}

/** The colour of a state badge (see `StatusBadge`): only a confirmed refund is shown as good. */
export function refundTone(state: RefundState): string {
  if (state === 'refunded') return 'SUCCEEDED';
  if (state === 'failed') return 'FAILED';
  if (state === 'other') return 'OTHER';
  return 'PROCESSING';
}

/** The order's refund state as the customer sees it (only for orders that ended undelivered). */
export function orderRefundState(customerStatus: string): RefundState | null {
  switch (customerStatus) {
    case 'CANCELLED_REFUND_PENDING':
      return 'beingConfirmed';
    case 'CANCELLED_REFUND_SUCCEEDED':
      return 'refunded';
    case 'CANCELLED_REFUND_FAILED':
      return 'failed';
    default:
      return null;
  }
}

// ── what may be proposed for an order ─────────────────────────────────────────

/** Order states a manual online proposal is accepted in (the API re-checks). */
const CLOSED_ORDER_STATUSES = [
  'COMPLETED',
  'CANCELLED',
  'REJECTED',
  'EXPIRED',
  'FULFILLMENT_FAILED',
];

export type NothingToPropose =
  'noPayment' | 'notCaptured' | 'useCancellation' | 'notCollected' | 'nothingLeft';

export type ProposalOffer =
  | { kind: 'ONLINE' }
  | { kind: 'CASH' }
  | { kind: 'NONE'; why: Exclude<NothingToPropose, 'nothingLeft'> };

/**
 * What the order's state and payment, as the API reports them, would allow proposing. It never
 * works out an amount: how much may still be refunded comes from the API.
 */
export function proposalOffer(order: {
  status: string;
  payment: { method: string; status: string } | null;
}): ProposalOffer {
  const { payment } = order;
  if (!payment) return { kind: 'NONE', why: 'noPayment' };
  if (payment.method === 'CASH') {
    return payment.status === 'COLLECTED'
      ? { kind: 'CASH' }
      : { kind: 'NONE', why: 'notCollected' };
  }
  if (payment.status !== 'CAPTURED') return { kind: 'NONE', why: 'notCaptured' };
  return CLOSED_ORDER_STATUSES.includes(order.status)
    ? { kind: 'ONLINE' }
    : { kind: 'NONE', why: 'useCancellation' };
}

/**
 * What the order card offers. Whether anything may be proposed, and by which route, is the API's
 * answer (`refundableMethod`, `refundableMinor`); the order's state only words why not.
 */
export function cardOffer(
  refundable: { refundableMinor: string | null; refundableMethod: string | null },
  order: Parameters<typeof proposalOffer>[0],
): { kind: 'ONLINE' | 'CASH' } | { kind: 'NONE'; why: NothingToPropose } {
  const { refundableMinor, refundableMethod } = refundable;
  if (refundableMinor && refundableMinor !== '0' && refundableMethod) {
    return { kind: refundableMethod === 'CASH' ? 'CASH' : 'ONLINE' };
  }
  const offer = proposalOffer(order);
  return { kind: 'NONE', why: offer.kind === 'NONE' ? offer.why : 'nothingLeft' };
}

// ── proposals ─────────────────────────────────────────────────────────────────

export interface RequestRow {
  status: string;
  proposedBy: string;
}

export interface RequestActions {
  approve: boolean;
  reject: boolean;
  cancel: boolean;
  /** The viewer proposed it: a second person must decide. */
  ownProposal: boolean;
}

/**
 * Approve and reject need `refunds.approve` and another person; cancel needs `refunds.propose`
 * (the route's permission) and is for the proposer or someone who may approve.
 */
export function requestActions(row: RequestRow, viewer: Viewer): RequestActions {
  const open = row.status === 'PROPOSED';
  const own = sameActor(viewer.id, row.proposedBy);
  const decides = open && !own && can(viewer, 'refunds.approve');
  return {
    approve: decides,
    reject: decides,
    cancel: open && can(viewer, 'refunds.propose') && (own || can(viewer, 'refunds.approve')),
    ownProposal: open && own,
  };
}

// ── cash payout ───────────────────────────────────────────────────────────────

export interface CashRefundRow {
  refundId: string;
  status: string;
  supersedesRefundId: string | null;
  disbursement: { status: string; recordedBy: string } | null;
}

export interface CashActions {
  record: boolean;
  confirm: boolean;
  reject: boolean;
  evidence: boolean;
  /** The viewer recorded the payment: a different person must confirm or reject it. */
  ownRecord: boolean;
  retry: boolean;
}

/**
 * Whether a failed refund already has a retry: a refund that supersedes it, or a proposal to do so
 * that is waiting or approved.
 */
export function hasRetry(
  refundId: string,
  refunds: readonly { supersedesRefundId: string | null }[],
  requests: readonly { supersedesRefundId: string | null; status: string }[],
): boolean {
  return (
    refunds.some((r) => r.supersedesRefundId === refundId) ||
    requests.some(
      (r) => r.supersedesRefundId === refundId && ['PROPOSED', 'APPROVED'].includes(r.status),
    )
  );
}

export function cashActions(row: CashRefundRow, viewer: Viewer, retried: boolean): CashActions {
  const pays = can(viewer, 'refunds.disburse');
  const d = row.disbursement;
  const open = d?.status === 'RECORDED';
  const own = open && sameActor(viewer.id, d?.recordedBy);
  return {
    record: pays && !d && row.status === 'REQUESTED',
    confirm: pays && open && !own,
    reject: pays && open && !own,
    evidence: pays && Boolean(d),
    ownRecord: own,
    retry: can(viewer, 'refunds.propose') && row.status === 'FAILED' && !retried,
  };
}

// ── payment cases ─────────────────────────────────────────────────────────────

/** Kinds the provider can be asked about by a person (the API refuses the rest). */
const RECHECKABLE = [
  'ATTEMPT_CREATE_UNKNOWN',
  'ATTEMPT_UNKNOWN',
  'REFUND_UNKNOWN',
  'FEE_NOT_REPORTED',
];
/** Kinds whose outcome can be declared "not found at the provider". */
const CHECKABLE = ['ATTEMPT_CREATE_UNKNOWN', 'ATTEMPT_UNKNOWN', 'REFUND_UNKNOWN'];

export interface CaseRow {
  kind: string;
  status: string;
  subjectType: string;
  paymentId: string | null;
  proposedBy: string | null;
  attempt: {
    status: string;
    providerSessionRef: string | null;
    providerPaymentRef: string | null;
  } | null;
  refund: { status: string; providerRefundRef: string | null } | null;
}

export interface CaseActions {
  recheck: boolean;
  proposeNotFound: boolean;
  approve: boolean;
  reject: boolean;
  /** The viewer proposed the resolution: a second person must decide. */
  ownProposal: boolean;
}

/** The provider never named the object, and it is still unsettled. */
function unnamed(c: CaseRow): boolean {
  if (!c.paymentId) return false;
  if (c.subjectType === 'REFUND') {
    return (
      c.refund !== null &&
      !c.refund.providerRefundRef &&
      ['PROCESSING', 'UNKNOWN'].includes(c.refund.status)
    );
  }
  return (
    c.attempt !== null &&
    !c.attempt.providerSessionRef &&
    !c.attempt.providerPaymentRef &&
    ['CREATED', 'UNKNOWN', 'PENDING'].includes(c.attempt.status)
  );
}

/**
 * The only resolution a person can propose is "not found at the provider", on an escalated case
 * whose object the provider never named. Nothing marks a payment or refund as successful. Age and
 * the number of checks are policy values the API applies.
 */
export function caseActions(c: CaseRow, viewer: Viewer): CaseActions {
  const acts = can(viewer, 'payments.reconcile') && c.status !== 'RESOLVED';
  const proposed = c.status === 'RESOLUTION_PROPOSED';
  const own = proposed && sameActor(viewer.id, c.proposedBy);
  return {
    recheck: acts && RECHECKABLE.includes(c.kind),
    proposeNotFound: acts && c.status === 'ESCALATED' && CHECKABLE.includes(c.kind) && unnamed(c),
    approve: acts && proposed && !own,
    reject: acts && proposed && !own,
    ownProposal: own,
  };
}

/** A failed refund whose retry can be proposed from its case (with `refunds.propose`). */
export function caseOffersRetry(c: CaseRow, viewer: Viewer): boolean {
  return (
    can(viewer, 'refunds.propose') && c.kind === 'REFUND_FAILED' && c.refund?.status === 'FAILED'
  );
}

export interface EvidenceEntry {
  type: string;
  result?: string;
  source?: string;
  status?: string;
  reason?: string;
  ref?: string;
  amountMinor?: string;
  currency?: string;
  recordedAmountMinor?: string;
  recordedCurrency?: string;
  at?: string;
}

const EVIDENCE_FIELDS = [
  'result',
  'source',
  'status',
  'reason',
  'ref',
  'amountMinor',
  'currency',
  'recordedAmountMinor',
  'recordedCurrency',
  'at',
] as const;

/**
 * The case's evidence, keeping only the known text fields: whatever else an entry might carry is
 * never shown.
 */
export function evidenceEntries(evidence: unknown): EvidenceEntry[] {
  const list = Array.isArray(evidence) ? evidence : evidence ? [evidence] : [];
  return list.flatMap((raw: unknown) => {
    if (!raw || typeof raw !== 'object') return [];
    const source = raw as Record<string, unknown>;
    if (typeof source['type'] !== 'string') return [];
    const entry: EvidenceEntry = { type: source['type'] };
    for (const field of EVIDENCE_FIELDS) {
      const value = source[field];
      if (typeof value === 'string') entry[field] = value;
    }
    return [entry];
  });
}

// ── request bodies ────────────────────────────────────────────────────────────

export const ALLOCATION_FIELDS = [
  'merchantPayableReversalMinor',
  'commissionReversalMinor',
  'deliveryFeeReversalMinor',
  'platformDiscountReversalMinor',
  'platformAbsorbedMinor',
] as const;
export type AllocationField = (typeof ALLOCATION_FIELDS)[number];
export type Allocation = Record<AllocationField, string>;

/**
 * Who bears a refund after completion, exactly as typed. Every part must be typed (zero included):
 * nothing is filled in by default (D-032). Returns null when a part is missing or not an amount.
 */
export function allocationFrom(
  typed: Partial<Record<AllocationField, string>>,
  exponent: number | null | undefined,
): Allocation | null {
  if (typeof exponent !== 'number') return null;
  const out: Partial<Allocation> = {};
  for (const field of ALLOCATION_FIELDS) {
    const minor = toMinor(typed[field] ?? '', exponent);
    if (minor === null) return null;
    out[field] = minor;
  }
  return out as Allocation;
}

/**
 * The split to offer for a proposal of [amountMinor]: that of the suggested lines refunding
 * exactly this amount, and only when they all split it the same way. Otherwise the person types it.
 */
export function suggestedAllocation(
  suggestions: readonly { refundMinor: string; allocation: Allocation }[],
  amountMinor: string,
): Allocation | null {
  const [first, ...others] = suggestions.filter((s) => s.refundMinor === amountMinor);
  if (!first) return null;
  const same = others.every((other) =>
    ALLOCATION_FIELDS.every((field) => other.allocation[field] === first.allocation[field]),
  );
  return same ? first.allocation : null;
}

export type ProposalInput =
  | {
      method: 'PROVIDER';
      orderId: string;
      amountMinor: string;
      reasonCode: ManualRefundReason;
      note: string;
      supersedesRefundId?: string;
    }
  | {
      method: 'CASH';
      orderId: string;
      amountMinor: string;
      note: string;
      supersedesRefundId?: string;
    };

/**
 * A proposal from what was typed, or the field that is wrong. A retry of a failed refund repeats
 * its amount (`retry.amountMinor`), which is not typed.
 */
export function proposalFrom(input: {
  method: 'PROVIDER' | 'CASH';
  orderId: string;
  amount: string;
  exponent: number | null | undefined;
  reasonCode: ManualRefundReason | '';
  note: string;
  retry?: { refundId: string; amountMinor: string };
}): { ok: true; value: ProposalInput } | { ok: false; error: 'amount' | 'reason' | 'note' } {
  const amountMinor = input.retry?.amountMinor ?? amountToMinor(input.amount, input.exponent);
  if (!amountMinor) return { ok: false, error: 'amount' };
  const note = input.note.trim();
  if (note.length < 3 || note.length > 1000) return { ok: false, error: 'note' };
  const common = {
    orderId: input.orderId,
    amountMinor,
    note,
    ...(input.retry ? { supersedesRefundId: input.retry.refundId } : {}),
  };
  if (input.method === 'CASH') return { ok: true, value: { method: 'CASH', ...common } };
  if (!input.reasonCode) return { ok: false, error: 'reason' };
  return { ok: true, value: { method: 'PROVIDER', reasonCode: input.reasonCode, ...common } };
}

/** Notes and reasons the API limits to 3–500 characters; null when outside. */
export function shortNote(input: string): string | null {
  const note = input.trim();
  return note.length >= 3 && note.length <= 500 ? note : null;
}

// ── idempotency ───────────────────────────────────────────────────────────────

/**
 * One Idempotency-Key per attempt: repeating the same request (after a step-up or a lost
 * connection) sends the same key; a changed request gets a new one. Forget it after success.
 */
export function attemptKeys(newKey: () => string = () => crypto.randomUUID()) {
  const keys = new Map<string, string>();
  return {
    keyFor(signature: string): string {
      let key = keys.get(signature);
      if (!key) {
        key = newKey();
        keys.set(signature, key);
      }
      return key;
    },
    done(signature: string): void {
      keys.delete(signature);
    },
  };
}

/** Stable codes that mean "the record changed": the lists are loaded again. */
export const REFUND_STALE_CODES = new Set([
  'VERSION_CONFLICT',
  'REFUND_REQUEST_NOT_OPEN',
  'DISBURSEMENT_EXISTS',
  'DISBURSEMENT_NOT_OPEN',
  'REFUND_STATE_CONFLICT',
  'REFUND_NOT_SUPERSEDABLE',
  'CASE_RESOLVED',
  'CASE_NOT_PROPOSED',
  'CASE_NOT_ESCALATED',
  'CASE_ALREADY_PROPOSED',
  'CASE_SUBJECT_CHANGED',
  'PROVIDER_OBJECT_FOUND',
]);
