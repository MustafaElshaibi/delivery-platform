import { z } from 'zod';
import { postingRefused } from './cash-rules.js';
import { defineRule, line } from './rule.js';

/**
 * Accrual postings, version 1 (T-SETTLEMENT-002 R3; D-040; settlement-lifecycle §3.1 N7, N8).
 * Courier pay additions and approved compensation become payables of the beneficiary. Development
 * rules: not reviewed by an accountant and not for real money until that review.
 *
 * The cost and compensation variants of an addition share one kind and source, so a row can be
 * posted only once whichever variant is used.
 */

const id = z.string().min(1);
const positive = z.bigint();
const C = 'courier-1';
const M = 'merchant-1';

const additionInput = z.strictObject({ courierId: id, amountMinor: positive });

/** Waiting time, return trip, bonus and adjustment: ordinary courier cost (D-040). */
export const COURIER_ADDITION_ACCRUED_COST = defineRule({
  key: 'courier.addition_accrued.cost',
  version: 1,
  kind: 'courier.addition_accrued',
  sourceType: 'courier_pay_addition',
  accounts: ['expense_courier_cost', 'courier_payable'],
  review: { status: 'DEVELOPMENT' },
  productionGate: 'NEEDS_APPROVAL',
  input: additionInput,
  build: ({ courierId, amountMinor }) => {
    if (amountMinor < 0n) throw postingRefused('negative courier pay addition');
    return [
      ...line('expense_courier_cost', null, 'DEBIT', amountMinor),
      ...line('courier_payable', courierId, 'CREDIT', amountMinor),
    ];
  },
  examples: [
    {
      name: 'N7: waiting time 5000',
      input: { courierId: C, amountMinor: 5000n },
      currencyExponent: 2,
      lines: [
        { code: 'expense_courier_cost', ownerId: null, side: 'DEBIT', amountMinor: 5000n },
        { code: 'courier_payable', ownerId: C, side: 'CREDIT', amountMinor: 5000n },
      ],
    },
  ],
});

/** Failed-delivery pay: courier compensation (D-040). */
export const COURIER_ADDITION_ACCRUED_COMPENSATION = defineRule({
  key: 'courier.addition_accrued.compensation',
  version: 1,
  kind: 'courier.addition_accrued',
  sourceType: 'courier_pay_addition',
  accounts: ['expense_courier_compensation', 'courier_payable'],
  review: { status: 'DEVELOPMENT' },
  productionGate: 'NEEDS_APPROVAL',
  input: additionInput,
  build: ({ courierId, amountMinor }) => {
    if (amountMinor < 0n) throw postingRefused('negative courier pay addition');
    return [
      ...line('expense_courier_compensation', null, 'DEBIT', amountMinor),
      ...line('courier_payable', courierId, 'CREDIT', amountMinor),
    ];
  },
  examples: [
    {
      name: 'N7: failed-delivery pay 8000',
      input: { courierId: C, amountMinor: 8000n },
      currencyExponent: 2,
      lines: [
        {
          code: 'expense_courier_compensation',
          ownerId: null,
          side: 'DEBIT',
          amountMinor: 8000n,
        },
        { code: 'courier_payable', ownerId: C, side: 'CREDIT', amountMinor: 8000n },
      ],
    },
  ],
});

const compensationInput = z.strictObject({ beneficiaryId: id, amountMinor: positive });

/** N8, merchant beneficiary: Dr expense_merchant_compensation / Cr merchant_payable. */
export const COMPENSATION_ACCRUED_MERCHANT = defineRule({
  key: 'compensation.accrued.merchant',
  version: 1,
  kind: 'compensation.accrued',
  sourceType: 'compensation_proposal',
  accounts: ['expense_merchant_compensation', 'merchant_payable'],
  review: { status: 'DEVELOPMENT' },
  productionGate: 'NEEDS_APPROVAL',
  input: compensationInput,
  build: ({ beneficiaryId, amountMinor }) => {
    if (amountMinor < 0n) throw postingRefused('negative compensation');
    return [
      ...line('expense_merchant_compensation', null, 'DEBIT', amountMinor),
      ...line('merchant_payable', beneficiaryId, 'CREDIT', amountMinor),
    ];
  },
  examples: [
    {
      name: 'N8: merchant compensation 25000',
      input: { beneficiaryId: M, amountMinor: 25000n },
      currencyExponent: 2,
      lines: [
        {
          code: 'expense_merchant_compensation',
          ownerId: null,
          side: 'DEBIT',
          amountMinor: 25000n,
        },
        { code: 'merchant_payable', ownerId: M, side: 'CREDIT', amountMinor: 25000n },
      ],
    },
  ],
});

/** N8, courier beneficiary: Dr expense_courier_compensation / Cr courier_payable. */
export const COMPENSATION_ACCRUED_COURIER = defineRule({
  key: 'compensation.accrued.courier',
  version: 1,
  kind: 'compensation.accrued',
  sourceType: 'compensation_proposal',
  accounts: ['expense_courier_compensation', 'courier_payable'],
  review: { status: 'DEVELOPMENT' },
  productionGate: 'NEEDS_APPROVAL',
  input: compensationInput,
  build: ({ beneficiaryId, amountMinor }) => {
    if (amountMinor < 0n) throw postingRefused('negative compensation');
    return [
      ...line('expense_courier_compensation', null, 'DEBIT', amountMinor),
      ...line('courier_payable', beneficiaryId, 'CREDIT', amountMinor),
    ];
  },
  examples: [
    {
      name: 'N8: courier compensation 12000',
      input: { beneficiaryId: C, amountMinor: 12000n },
      currencyExponent: 2,
      lines: [
        {
          code: 'expense_courier_compensation',
          ownerId: null,
          side: 'DEBIT',
          amountMinor: 12000n,
        },
        { code: 'courier_payable', ownerId: C, side: 'CREDIT', amountMinor: 12000n },
      ],
    },
  ],
});

export const ACCRUAL_RULES = [
  COURIER_ADDITION_ACCRUED_COST,
  COURIER_ADDITION_ACCRUED_COMPENSATION,
  COMPENSATION_ACCRUED_MERCHANT,
  COMPENSATION_ACCRUED_COURIER,
] as const;

/** D-040 classification: failed-delivery pay is compensation, every other addition is cost. */
export function additionRuleKey(kind: string): string {
  return kind === 'FAILED_DELIVERY'
    ? COURIER_ADDITION_ACCRUED_COMPENSATION.key
    : COURIER_ADDITION_ACCRUED_COST.key;
}

export function compensationRuleKey(beneficiary: 'COURIER' | 'MERCHANT'): string {
  return beneficiary === 'MERCHANT'
    ? COMPENSATION_ACCRUED_MERCHANT.key
    : COMPENSATION_ACCRUED_COURIER.key;
}
