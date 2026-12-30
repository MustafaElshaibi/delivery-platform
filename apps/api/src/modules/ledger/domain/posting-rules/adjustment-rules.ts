import { z } from 'zod';
import { catalogueAccount, type AccountCode } from '../account-catalogue.js';
import { TEMPLATE_SPECS, type AdjustmentTemplate } from '../adjustment.js';
import { defineRule, line, type RuleLine } from './rule.js';

/**
 * Authorised adjustment templates, version 1 (T-SETTLEMENT-002 R8; settlement-lifecycle §3.1
 * N16, N17 and the template table). Each template is one rule: the adjustment service decides
 * who may post it and when (policy, four eyes, caps); a rule only shapes the lines. Development
 * rules: not reviewed by an accountant.
 *
 * `MERCHANT_RECEIVABLE_WRITE_OFF` has no rule: it has no approved account to post to.
 */

const input = z.strictObject({
  /** The merchant or courier whose account the template moves. */
  partyId: z.string().min(1),
  amountMinor: z.bigint().positive(),
});

const M = 'merchant-1';
const C = 'courier-1';

/** The party owns an account only when the catalogue says the account has an owner. */
const ownerOf = (code: AccountCode, partyId: string) =>
  catalogueAccount(code)?.owner === 'PLATFORM' ? null : partyId;

const define = (
  template: Exclude<AdjustmentTemplate, 'MERCHANT_RECEIVABLE_WRITE_OFF'>,
  debit: AccountCode,
  credit: AccountCode,
  example: { name: string; partyId: string; amountMinor: bigint; lines: readonly RuleLine[] },
) => {
  const key = TEMPLATE_SPECS[template].ruleKey!;
  return defineRule({
    key,
    version: 1,
    kind: key,
    sourceType: 'ledger_adjustment',
    accounts: [debit, credit],
    review: { status: 'DEVELOPMENT' },
    productionGate: 'NEEDS_APPROVAL',
    input,
    build: ({ partyId, amountMinor }): RuleLine[] => [
      ...line(debit, ownerOf(debit, partyId), 'DEBIT', amountMinor),
      ...line(credit, ownerOf(credit, partyId), 'CREDIT', amountMinor),
    ],
    examples: [
      {
        name: example.name,
        input: { partyId: example.partyId, amountMinor: example.amountMinor },
        currencyExponent: 2,
        lines: example.lines,
      },
    ],
  });
};

export const COMMISSION_UNDERCHARGED = define(
  'COMMISSION_UNDERCHARGED',
  'merchant_payable',
  'revenue_commission',
  {
    name: 'N16: 1000 more commission is due from the merchant',
    partyId: M,
    amountMinor: 1000n,
    lines: [
      { code: 'merchant_payable', ownerId: M, side: 'DEBIT', amountMinor: 1000n },
      { code: 'revenue_commission', ownerId: null, side: 'CREDIT', amountMinor: 1000n },
    ],
  },
);

export const COMMISSION_OVERCHARGED = define(
  'COMMISSION_OVERCHARGED',
  'revenue_commission',
  'merchant_payable',
  {
    name: 'N16 mirror: 1000 of commission is returned to the merchant',
    partyId: M,
    amountMinor: 1000n,
    lines: [
      { code: 'revenue_commission', ownerId: null, side: 'DEBIT', amountMinor: 1000n },
      { code: 'merchant_payable', ownerId: M, side: 'CREDIT', amountMinor: 1000n },
    ],
  },
);

export const MERCHANT_GOODWILL_CREDIT = define(
  'MERCHANT_GOODWILL_CREDIT',
  'expense_merchant_compensation',
  'merchant_payable',
  {
    name: 'goodwill credit of 2500 to a merchant',
    partyId: M,
    amountMinor: 2500n,
    lines: [
      { code: 'expense_merchant_compensation', ownerId: null, side: 'DEBIT', amountMinor: 2500n },
      { code: 'merchant_payable', ownerId: M, side: 'CREDIT', amountMinor: 2500n },
    ],
  },
);

export const COURIER_GOODWILL_CREDIT = define(
  'COURIER_GOODWILL_CREDIT',
  'expense_courier_compensation',
  'courier_payable',
  {
    name: 'goodwill credit of 2500 to a courier',
    partyId: C,
    amountMinor: 2500n,
    lines: [
      { code: 'expense_courier_compensation', ownerId: null, side: 'DEBIT', amountMinor: 2500n },
      { code: 'courier_payable', ownerId: C, side: 'CREDIT', amountMinor: 2500n },
    ],
  },
);

/** Gated by policy: reductions are "later" (D-011, session 42). */
export const COURIER_PAY_REDUCTION = define(
  'COURIER_PAY_REDUCTION',
  'courier_payable',
  'expense_courier_cost',
  {
    name: 'a pay reduction of 1500',
    partyId: C,
    amountMinor: 1500n,
    lines: [
      { code: 'courier_payable', ownerId: C, side: 'DEBIT', amountMinor: 1500n },
      { code: 'expense_courier_cost', ownerId: null, side: 'CREDIT', amountMinor: 1500n },
    ],
  },
);

/** N17 (D-038): per case, four eyes, only up to the courier's reviewed receivable. */
export const COURIER_RECEIVABLE_RECOVERY = define(
  'COURIER_RECEIVABLE_RECOVERY',
  'courier_payable',
  'courier_receivable',
  {
    name: 'N17: 5000 of a reviewed courier debt recovered from earnings',
    partyId: C,
    amountMinor: 5000n,
    lines: [
      { code: 'courier_payable', ownerId: C, side: 'DEBIT', amountMinor: 5000n },
      { code: 'courier_receivable', ownerId: C, side: 'CREDIT', amountMinor: 5000n },
    ],
  },
);

export const ADJUSTMENT_RULES = [
  COMMISSION_UNDERCHARGED,
  COMMISSION_OVERCHARGED,
  MERCHANT_GOODWILL_CREDIT,
  COURIER_GOODWILL_CREDIT,
  COURIER_PAY_REDUCTION,
  COURIER_RECEIVABLE_RECOVERY,
] as const;
