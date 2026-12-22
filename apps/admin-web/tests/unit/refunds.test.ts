import { describe, expect, it } from 'vitest';
import { ar } from '../../src/i18n/messages.ar';
import { en } from '../../src/i18n/messages.en';
import { refundErrorsAr } from '../../src/i18n/refunds.ar';
import { refundErrorsEn } from '../../src/i18n/refunds.en';
import {
  ALLOCATION_FIELDS,
  allocationFrom,
  attemptKeys,
  cardOffer,
  CASE_KINDS,
  CASE_STATUSES,
  caseActions,
  caseOffersRetry,
  type CaseRow,
  CASH_REFUND_STATUSES,
  cashActions,
  type CashRefundRow,
  DISBURSEMENT_CHANNELS,
  evidenceEntries,
  hasRetry,
  MANUAL_REFUND_REASONS,
  orderRefundState,
  proposalFrom,
  proposalOffer,
  refundState,
  refundTone,
  REQUEST_STATUSES,
  requestActions,
  shortNote,
  type Viewer,
} from '../../src/lib/refunds';

const ME = '0198c000-0000-7000-8000-000000000001';
const OTHER = '0198c000-0000-7000-8000-000000000002';
const viewer = (...permissions: string[]): Viewer => ({ id: ME, permissions });
const FINANCE = viewer(
  'payments.read',
  'refunds.propose',
  'refunds.approve',
  'refunds.disburse',
  'payments.reconcile',
);
const SUPPORT = viewer('payments.read', 'refunds.propose');
const OPS = viewer('payments.read');

describe('refund state in words', () => {
  it('says "refunded" only for a refund the API reports as succeeded', () => {
    const statuses = ['REQUESTED', 'PROCESSING', 'UNKNOWN', 'SUCCEEDED', 'FAILED', 'SOMETHING'];
    for (const method of ['CASH', 'PROVIDER'] as const) {
      expect(statuses.filter((s) => refundState(s, method) === 'refunded')).toEqual(['SUCCEEDED']);
    }
    expect(refundState('UNKNOWN', 'PROVIDER')).toBe('beingConfirmed');
    expect(refundState('PROCESSING', 'PROVIDER')).toBe('beingConfirmed');
    expect(refundState('PROCESSING', 'CASH')).toBe('beingConfirmed');
    expect(refundState('REQUESTED', 'CASH')).toBe('awaitingPayout');
    expect(refundState('REQUESTED', 'PROVIDER')).toBe('requested');
    expect(refundState('FAILED', 'PROVIDER')).toBe('failed');
    expect(refundState('SOMETHING', 'CASH')).toBe('other');
    expect(en.refunds.state.beingConfirmed).toBe('Being confirmed');
    expect(en.refunds.state.beingConfirmed).not.toMatch(/refunded/i);
  });

  it('shows the good colour only for a confirmed refund', () => {
    expect(refundTone('refunded')).toBe('SUCCEEDED');
    for (const state of ['requested', 'awaitingPayout', 'beingConfirmed'] as const) {
      expect(refundTone(state)).toBe('PROCESSING');
    }
    expect(refundTone('failed')).toBe('FAILED');
    expect(refundTone('other')).toBe('OTHER');
  });

  it("reads the order's refund state from the customer status", () => {
    expect(orderRefundState('CANCELLED_REFUND_PENDING')).toBe('beingConfirmed');
    expect(orderRefundState('CANCELLED_REFUND_SUCCEEDED')).toBe('refunded');
    expect(orderRefundState('CANCELLED_REFUND_FAILED')).toBe('failed');
    expect(orderRefundState('COMPLETED')).toBeNull();
    expect(orderRefundState('CANCELLED')).toBeNull();
  });
});

describe('wording', () => {
  const both = [en, ar];
  const has = (table: Record<string, string>, keys: readonly string[]) => {
    for (const key of keys) expect(table[key], key).toBeTruthy();
  };

  it('has every status, kind, reason and choice in both languages', () => {
    for (const t of both) {
      has(t.refunds.requestStatus, REQUEST_STATUSES);
      has(t.refunds.cases.status, CASE_STATUSES);
      has(t.refunds.cases.kind, CASE_KINDS);
      has(t.refunds.reason, [...MANUAL_REFUND_REASONS, 'CASH_OVERPAYMENT_KEPT']);
      has(t.refunds.method, ['CASH', 'PROVIDER']);
      has(t.refunds.channel, DISBURSEMENT_CHANNELS);
      has(t.refunds.disbursementStatus, ['RECORDED', 'CONFIRMED', 'REJECTED']);
      has(t.refunds.cases.resolutions, ['PROVIDER_NOT_FOUND', 'REFUNDED']);
      has(t.refunds.cases.subject, ['ATTEMPT', 'REFUND']);
      has(t.refunds.cases.result, ['CONFIRMED', 'PENDING', 'NOT_FOUND', 'INCONCLUSIVE', 'ERROR']);
      has(t.refunds.decide.allocation, ALLOCATION_FIELDS);
      for (const status of CASH_REFUND_STATUSES) {
        expect(t.refunds.state[refundState(status, 'CASH')]).toBeTruthy();
      }
    }
  });

  it('has every refusal of the refund and case routes in both languages', () => {
    expect(Object.keys(refundErrorsAr).sort()).toEqual(Object.keys(refundErrorsEn).sort());
    for (const t of both) {
      has(t.errors as Record<string, string>, [
        ...Object.keys(refundErrorsEn),
        'FOUR_EYES_REQUIRED',
        'EVIDENCE_NOT_ATTACHABLE',
        'RECENT_AUTH_REQUIRED',
        'FORBIDDEN',
      ]);
    }
  });

  it('writes the Arabic texts in Arabic', () => {
    for (const text of Object.values(refundErrorsAr)) expect(text).toMatch(/[\u0600-\u06ff]/);
    for (const table of [ar.refunds.state, ar.refunds.cases.kind, ar.refunds.reason]) {
      for (const text of Object.values(table)) expect(text).toMatch(/[\u0600-\u06ff]/);
    }
  });
});

describe('what may be proposed for an order', () => {
  const online = (status: string, payment = 'CAPTURED') => ({
    status,
    payment: { method: 'ONLINE', status: payment },
  });

  it('offers an online refund only for a captured payment of a finished order', () => {
    for (const status of ['COMPLETED', 'CANCELLED', 'REJECTED', 'EXPIRED', 'FULFILLMENT_FAILED']) {
      expect(proposalOffer(online(status))).toEqual({ kind: 'ONLINE' });
    }
    expect(proposalOffer(online('PREPARING'))).toEqual({ kind: 'NONE', why: 'useCancellation' });
    for (const payment of ['PENDING', 'FAILED', 'UNKNOWN', 'CANCELLED', 'PROCESSING']) {
      expect(proposalOffer(online('CANCELLED', payment))).toEqual({
        kind: 'NONE',
        why: 'notCaptured',
      });
    }
  });

  it('offers a cash refund only once cash was collected', () => {
    const cash = (status: string) => ({
      status: 'COMPLETED',
      payment: { method: 'CASH', status },
    });
    expect(proposalOffer(cash('COLLECTED'))).toEqual({ kind: 'CASH' });
    expect(proposalOffer(cash('PENDING'))).toEqual({ kind: 'NONE', why: 'notCollected' });
    expect(proposalOffer({ status: 'COMPLETED', payment: null })).toEqual({
      kind: 'NONE',
      why: 'noPayment',
    });
  });
});

describe('the order card offer', () => {
  const done = { status: 'COMPLETED', payment: { method: 'ONLINE', status: 'CAPTURED' } };
  const nothing = { refundableMinor: null, refundableMethod: null };

  it('follows the API: its amount and route', () => {
    expect(cardOffer({ refundableMinor: '5', refundableMethod: 'PROVIDER' }, done)).toEqual({
      kind: 'ONLINE',
    });
    expect(cardOffer({ refundableMinor: '5', refundableMethod: 'CASH' }, done)).toEqual({
      kind: 'CASH',
    });
  });

  it('offers nothing when the amount is null or zero, and says why', () => {
    for (const view of [nothing, { refundableMinor: '0', refundableMethod: 'PROVIDER' }]) {
      expect(cardOffer(view, done)).toEqual({ kind: 'NONE', why: 'nothingLeft' });
    }
    expect(cardOffer(nothing, { ...done, status: 'PREPARING' })).toEqual({
      kind: 'NONE',
      why: 'useCancellation',
    });
  });
});

describe('deciding a proposal', () => {
  const open = (proposedBy: string) => ({ status: 'PROPOSED', proposedBy });

  it('lets another person with refunds.approve decide', () => {
    expect(requestActions(open(OTHER), FINANCE)).toEqual({
      approve: true,
      reject: true,
      cancel: true,
      ownProposal: false,
    });
  });

  it('never lets the proposer approve or reject', () => {
    expect(requestActions(open(ME), FINANCE)).toEqual({
      approve: false,
      reject: false,
      cancel: true,
      ownProposal: true,
    });
  });

  it('lets support cancel only its own proposal, and a reader do nothing', () => {
    expect(requestActions(open(ME), SUPPORT)).toEqual({
      approve: false,
      reject: false,
      cancel: true,
      ownProposal: true,
    });
    expect(Object.values(requestActions(open(OTHER), SUPPORT))).not.toContain(true);
    expect(Object.values(requestActions(open(OTHER), OPS))).not.toContain(true);
    // The cancel route itself needs refunds.propose.
    expect(requestActions(open(OTHER), viewer('refunds.approve')).cancel).toBe(false);
  });

  it('offers nothing once decided', () => {
    for (const status of ['APPROVED', 'REJECTED', 'CANCELLED']) {
      expect(Object.values(requestActions({ status, proposedBy: OTHER }, FINANCE))).not.toContain(
        true,
      );
    }
  });
});

describe('paying a cash refund', () => {
  const row = (
    status: string,
    disbursement: CashRefundRow['disbursement'] = null,
  ): CashRefundRow => ({ refundId: 'r1', status, supersedesRefundId: null, disbursement });

  it('records a payout once, then needs a different person to confirm or reject it', () => {
    expect(cashActions(row('REQUESTED'), FINANCE, false).record).toBe(true);
    const mine = cashActions(
      row('PROCESSING', { status: 'RECORDED', recordedBy: ME }),
      FINANCE,
      false,
    );
    expect(mine).toMatchObject({ record: false, confirm: false, reject: false, ownRecord: true });
    const theirs = cashActions(
      row('PROCESSING', { status: 'RECORDED', recordedBy: OTHER }),
      FINANCE,
      false,
    );
    expect(theirs).toMatchObject({ record: false, confirm: true, reject: true, evidence: true });
    const done = cashActions(
      row('SUCCEEDED', { status: 'CONFIRMED', recordedBy: OTHER }),
      FINANCE,
      false,
    );
    expect(done).toMatchObject({ record: false, confirm: false, reject: false, retry: false });
  });

  it('gives no payout control without refunds.disburse', () => {
    for (const who of [SUPPORT, OPS]) {
      for (const r of [
        row('REQUESTED'),
        row('PROCESSING', { status: 'RECORDED', recordedBy: OTHER }),
      ]) {
        expect(cashActions(r, who, false)).toMatchObject({
          record: false,
          confirm: false,
          reject: false,
          evidence: false,
        });
      }
    }
  });

  it('proposes a failed refund again only when it has no retry', () => {
    expect(cashActions(row('FAILED'), SUPPORT, false).retry).toBe(true);
    expect(cashActions(row('FAILED'), SUPPORT, true).retry).toBe(false);
    expect(cashActions(row('FAILED'), OPS, false).retry).toBe(false);
    expect(hasRetry('r1', [{ supersedesRefundId: 'r1' }], [])).toBe(true);
    for (const status of ['PROPOSED', 'APPROVED']) {
      expect(hasRetry('r1', [], [{ supersedesRefundId: 'r1', status }])).toBe(true);
    }
    for (const status of ['REJECTED', 'CANCELLED']) {
      expect(hasRetry('r1', [], [{ supersedesRefundId: 'r1', status }])).toBe(false);
    }
  });
});

describe('payment cases', () => {
  const attemptCase = (over: Partial<CaseRow> = {}): CaseRow => ({
    kind: 'ATTEMPT_UNKNOWN',
    status: 'ESCALATED',
    subjectType: 'ATTEMPT',
    paymentId: 'p1',
    proposedBy: null,
    attempt: { status: 'UNKNOWN', providerSessionRef: null, providerPaymentRef: null },
    refund: null,
    ...over,
  });

  it('can ask the provider again and, when escalated and never named, propose "not found"', () => {
    expect(caseActions(attemptCase(), FINANCE)).toEqual({
      recheck: true,
      proposeNotFound: true,
      approve: false,
      reject: false,
      ownProposal: false,
    });
    expect(caseActions(attemptCase({ status: 'OPEN' }), FINANCE).proposeNotFound).toBe(false);
  });

  it('proposes nothing once the provider named the object or it settled', () => {
    for (const attempt of [
      { status: 'UNKNOWN', providerSessionRef: 'cs_1', providerPaymentRef: null },
      { status: 'UNKNOWN', providerSessionRef: null, providerPaymentRef: 'pi_1' },
      { status: 'CAPTURED', providerSessionRef: null, providerPaymentRef: null },
    ]) {
      expect(caseActions(attemptCase({ attempt }), FINANCE).proposeNotFound).toBe(false);
    }
    const refundCase = attemptCase({
      kind: 'REFUND_UNKNOWN',
      subjectType: 'REFUND',
      refund: { status: 'UNKNOWN', providerRefundRef: null },
    });
    expect(caseActions(refundCase, FINANCE).proposeNotFound).toBe(true);
    expect(
      caseActions(
        { ...refundCase, refund: { status: 'UNKNOWN', providerRefundRef: 're_1' } },
        FINANCE,
      ).proposeNotFound,
    ).toBe(false);
  });

  it('has no action for a kind the API cannot check', () => {
    for (const kind of ['AMOUNT_MISMATCH', 'STATE_CONFLICT', 'PROVIDER_DISPUTE']) {
      expect(Object.values(caseActions(attemptCase({ kind }), FINANCE))).not.toContain(true);
    }
  });

  it('needs a second person for the proposed resolution', () => {
    const proposed = (proposedBy: string) =>
      attemptCase({ status: 'RESOLUTION_PROPOSED', proposedBy });
    expect(caseActions(proposed(ME), FINANCE)).toMatchObject({
      approve: false,
      reject: false,
      ownProposal: true,
    });
    expect(caseActions(proposed(OTHER), FINANCE)).toMatchObject({
      approve: true,
      reject: true,
      proposeNotFound: false,
    });
  });

  it('gives no control without payments.reconcile, or on a resolved case', () => {
    for (const who of [SUPPORT, OPS]) {
      expect(Object.values(caseActions(attemptCase(), who))).not.toContain(true);
    }
    expect(Object.values(caseActions(attemptCase({ status: 'RESOLVED' }), FINANCE))).not.toContain(
      true,
    );
  });

  it('offers to propose a failed refund again only from its own case', () => {
    const failed = attemptCase({
      kind: 'REFUND_FAILED',
      subjectType: 'REFUND',
      refund: { status: 'FAILED', providerRefundRef: 're_1' },
    });
    expect(caseOffersRetry(failed, SUPPORT)).toBe(true);
    expect(caseOffersRetry(failed, OPS)).toBe(false);
    expect(caseOffersRetry(attemptCase(), FINANCE)).toBe(false);
    // Nothing on the case can turn it into a success.
    expect(Object.values(caseActions(failed, FINANCE))).not.toContain(true);
  });

  it('keeps only the known text fields of the evidence', () => {
    expect(
      evidenceEntries([
        {
          type: 'CHECK',
          result: 'NOT_FOUND',
          at: '2026-01-01T00:00:00Z',
          payload: { card: '4242' },
          amountMinor: 5,
        },
        { result: 'no type' },
        'text',
        null,
      ]),
    ).toEqual([{ type: 'CHECK', result: 'NOT_FOUND', at: '2026-01-01T00:00:00Z' }]);
    expect(evidenceEntries({ type: 'REFUND_FAILED', reason: 'PROVIDER_FAILED' })).toEqual([
      { type: 'REFUND_FAILED', reason: 'PROVIDER_FAILED' },
    ]);
    expect(evidenceEntries(null)).toEqual([]);
  });
});

describe('request bodies', () => {
  const base = {
    method: 'PROVIDER' as const,
    orderId: 'o1',
    amount: '12.345',
    exponent: 3,
    reasonCode: 'ITEM_MISSING' as const,
    note: '  one item was missing  ',
  };

  it('turns the typed amount into minor units with the currency digits', () => {
    expect(proposalFrom(base)).toEqual({
      ok: true,
      value: {
        method: 'PROVIDER',
        orderId: 'o1',
        amountMinor: '12345',
        reasonCode: 'ITEM_MISSING',
        note: 'one item was missing',
      },
    });
    expect(
      proposalFrom({ ...base, method: 'CASH', amount: '90071992547409.93', exponent: 2 }),
    ).toMatchObject({ ok: true, value: { amountMinor: '9007199254740993' } });
  });

  it('names the wrong field', () => {
    for (const amount of ['', '0', '-1', '1.2345', 'abc', '1e3']) {
      expect(proposalFrom({ ...base, amount }), amount).toEqual({ ok: false, error: 'amount' });
    }
    expect(proposalFrom({ ...base, exponent: undefined })).toEqual({ ok: false, error: 'amount' });
    expect(proposalFrom({ ...base, reasonCode: '' })).toEqual({ ok: false, error: 'reason' });
    expect(proposalFrom({ ...base, note: 'ab' })).toEqual({ ok: false, error: 'note' });
    expect(proposalFrom({ ...base, note: 'a'.repeat(1001) })).toEqual({
      ok: false,
      error: 'note',
    });
  });

  it("repeats the failed refund's amount on a retry", () => {
    expect(
      proposalFrom({
        ...base,
        method: 'CASH',
        amount: '999',
        retry: { refundId: 'r1', amountMinor: '500' },
      }),
    ).toMatchObject({ ok: true, value: { amountMinor: '500', supersedesRefundId: 'r1' } });
  });

  it('fills no allocation part by itself', () => {
    const typed = {
      merchantPayableReversalMinor: '1',
      commissionReversalMinor: '0.5',
      deliveryFeeReversalMinor: '0',
      platformDiscountReversalMinor: '0',
      platformAbsorbedMinor: '0',
    };
    expect(allocationFrom(typed, 2)).toEqual({
      merchantPayableReversalMinor: '100',
      commissionReversalMinor: '50',
      deliveryFeeReversalMinor: '0',
      platformDiscountReversalMinor: '0',
      platformAbsorbedMinor: '0',
    });
    expect(allocationFrom({ ...typed, platformAbsorbedMinor: '' }, 2)).toBeNull();
    expect(allocationFrom({}, 2)).toBeNull();
    expect(allocationFrom(typed, undefined)).toBeNull();
  });

  it('limits notes and reasons to 3–500 characters', () => {
    expect(shortNote('  ok ')).toBeNull();
    expect(shortNote(' fine ')).toBe('fine');
    expect(shortNote('a'.repeat(501))).toBeNull();
  });

  it('keeps one idempotency key per attempt until it succeeds', () => {
    let n = 0;
    const keys = attemptKeys(() => `key-${(n += 1)}`);
    expect(keys.keyFor('a')).toBe('key-1');
    expect(keys.keyFor('a')).toBe('key-1');
    expect(keys.keyFor('b')).toBe('key-2');
    keys.done('a');
    expect(keys.keyFor('a')).toBe('key-3');
  });
});
