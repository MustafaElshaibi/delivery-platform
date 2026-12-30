import { productionPostingGate } from '../../application/production-posting-gate.js';
import { POSTING_RULE_GATE } from '../../application/posting.service.js';
import { LedgerModule } from '../../ledger.module.js';
import { refusedInProduction } from './gate.js';
import {
  type MarketPostingUse,
  ruleUsed,
  onlineCompletionRules,
  unapprovedRules,
} from './readiness.js';
import { POSTING_RULES } from './registry.js';
import type { AnyPostingRule } from './rule.js';
import { registryProblems } from './validate.js';

/**
 * D-055: every rule's side of the production gate, pinned. A new rule fails here until its side is
 * decided and written down: ALWAYS_POSTS only for money already moved (or written with it).
 */
const ALWAYS_POSTS = [
  'cash.delivery_collected.merchant_courier',
  'cash.delivery_collected.platform_courier',
  'cash.handover_received',
  'cash.remittance_shortage',
  'courier.addition_accrued.compensation',
  'courier.addition_accrued.cost',
  'courier.payout_accrued',
  'office.bank_charge',
  'office.company_transfer_in',
  'office.company_transfer_out',
  'office.count_over',
  'office.count_short',
  'office.debt_repaid',
  'office.deposit_confirmed',
  'office.deposit_sent',
  'office.extra_cash_received',
  'office.extra_cash_released',
  'office.overage_returned',
  'office.shortage_brought',
  'online.captured',
  'online.provider_fee',
  'online.unapplied_capture',
  'online.unapplied_receipt',
  'payout.fee.platform',
  'payout.settled.bank',
  'payout.settled.cash',
  'payout.settled.provider',
  'provider.payout_settled',
  'refund.disbursed',
  'refund.disbursed.cash',
  'refund.liability.cash_overpayment',
  'refund.liability.prepayment',
  'refund.liability.unapplied_receipt',
  'settlement.collection_received.bank',
  'settlement.collection_received.cash',
];
const NEEDS_APPROVAL = [
  'adjustment.commission_overcharged',
  'adjustment.commission_undercharged',
  'adjustment.courier_goodwill_credit',
  'adjustment.courier_pay_reduction',
  'adjustment.courier_receivable_recovery',
  'adjustment.merchant_goodwill_credit',
  'cash.discrepancy_resolved',
  'compensation.accrued.courier',
  'compensation.accrued.merchant',
  'courier.addition_accrued.manual',
  'office.shortage_employee_debt',
  'office.shortage_loss',
  'online.order_completed.merchant_courier',
  'online.order_completed.platform_courier',
  'refund.liability.completed',
  'refund.liability.item_claim_platform',
  'refund.liability.item_claim_store',
  'settlement.normalised.merchant',
];

const keysOf = (side: AnyPostingRule['productionGate']) =>
  [...new Set(POSTING_RULES.filter((r) => r.productionGate === side).map((r) => r.key))].sort();

const nothing: MarketPostingUse = {
  cashOnDelivery: false,
  card: false,
  onlineStoreCourier: false,
  adjustments: false,
  officeCash: false,
  itemClaims: false,
};

describe('production posting gate (D-055)', () => {
  it('every registered rule is on the side written here', () => {
    expect(keysOf('ALWAYS_POSTS')).toEqual(ALWAYS_POSTS);
    expect(keysOf('NEEDS_APPROVAL')).toEqual(NEEDS_APPROVAL);
  });

  it('a rule that does not declare its side fails the registry check', () => {
    const { productionGate: _side, ...undeclared } = POSTING_RULES[0]!;
    expect(registryProblems([undeclared as AnyPostingRule]).join()).toContain(
      'production gate side is not declared',
    );
  });

  it('refuses only unapproved rules that can wait, and only in production', () => {
    const waits = POSTING_RULES.find((r) => r.key === 'online.order_completed.platform_courier')!;
    const moved = POSTING_RULES.find((r) => r.key === 'online.captured')!;
    const approved = {
      ...waits,
      review: { status: 'ACCOUNTING_APPROVED', ref: 'test', date: '2030-01-01' },
    } as const;
    const production = productionPostingGate('production');
    expect(production.allows(waits, 'm')).toBe(false);
    expect(production.allows(moved, 'm')).toBe(true);
    expect(production.allows(approved, 'm')).toBe(true);
    expect(refusedInProduction(approved)).toBe(false);
    for (const env of ['development', 'test', 'staging']) {
      expect(productionPostingGate(env).allows(waits, 'm')).toBe(true);
    }
  });

  it('LedgerModule binds it from NODE_ENV', () => {
    const providers = Reflect.getMetadata('providers', LedgerModule) as {
      provide?: unknown;
      useFactory?: (env: { NODE_ENV: string }) => ReturnType<typeof productionPostingGate>;
    }[];
    const bound = providers.find((p) => p.provide === POSTING_RULE_GATE)!;
    const waits = POSTING_RULES.find((r) => r.productionGate === 'NEEDS_APPROVAL')!;
    expect(bound.useFactory!({ NODE_ENV: 'production' }).allows(waits, 'm')).toBe(false);
    expect(bound.useFactory!({ NODE_ENV: 'test' }).allows(waits, 'm')).toBe(true);
  });
});

describe('rule-review readiness (settlement-lifecycle §8.3)', () => {
  const keys = (use: Partial<MarketPostingUse>) =>
    unapprovedRules(POSTING_RULES, { ...nothing, ...use }).keys;

  it('counts the rules of the methods and features the market switched on', () => {
    expect(keys({})).toContain('settlement.normalised.merchant');
    expect(keys({})).not.toContain('online.captured');
    expect(keys({})).not.toContain('cash.handover_received');
    expect(keys({ cashOnDelivery: true })).toContain('cash.handover_received');
    expect(keys({ card: true })).toContain('online.captured');
    expect(keys({ card: true })).not.toContain('online.order_completed.merchant_courier');
    expect(keys({ card: true, onlineStoreCourier: true })).toContain(
      'online.order_completed.merchant_courier',
    );
    expect(keys({ officeCash: true })).toContain('office.deposit_sent');
    expect(keys({ adjustments: true })).toContain('adjustment.courier_goodwill_credit');
  });

  it('counts a rule it does not recognise, so a new rule is never left out', () => {
    expect(ruleUsed('something.new', nothing)).toBe(true);
  });

  it('leaves out an approved rule', () => {
    const approved = POSTING_RULES.map((r) => ({
      ...r,
      review: { status: 'ACCOUNTING_APPROVED' as const, ref: 'test', date: '2030-01-01' },
    }));
    expect(unapprovedRules(approved, { ...nothing, card: true })).toEqual({
      keys: [],
      refusedByGate: 0,
    });
  });
});

describe('online completion rules by branch (D-055, D-056)', () => {
  const platform = 'online.order_completed.platform_courier';
  const store = 'online.order_completed.merchant_courier';
  it('needs the rule of every courier who could deliver', () => {
    expect(onlineCompletionRules('PLATFORM_ONLY')).toEqual([platform]);
    expect(onlineCompletionRules('STORE_ONLY')).toEqual([store]);
    expect(onlineCompletionRules('STORE_FIRST_THEN_PLATFORM')).toEqual([platform, store]);
  });
});
