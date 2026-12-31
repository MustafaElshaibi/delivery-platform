import { z } from 'zod';
import type { AccountCode } from '../account-catalogue.js';
import type { LedgerSide } from '../posting-rules.js';
import { defineRule, line, type ProductionGate, type RuleLine } from './rule.js';

/**
 * Office and courier cash, version 1 (T-SETTLEMENT-008; D-173a to D-173h, D-074e, D-074h).
 * DEVELOPMENT rules: the owner approved the choices for development, no accountant has reviewed
 * or approved them. Every posting belongs to one `office_cash_records` row.
 */

export const OFFICE_CASH_SOURCE_TYPE = 'office_cash_record';

const amount = z.bigint().positive();
const part = z.bigint().nonnegative();
const id = z.string().min(1);
const place = z.enum(['OFFICE', 'BANK']);
const placeAccount = (p: 'OFFICE' | 'BANK'): AccountCode =>
  p === 'OFFICE' ? 'platform_cash' : 'bank_clearing';

const E = 'employee-1';
const C = 'courier-1';

const l = (
  code: AccountCode,
  side: LedgerSide,
  amountMinor: bigint,
  ownerId: string | null = null,
) => ({ code, ownerId, side, amountMinor }) satisfies RuleLine;

/** A rule that moves one amount from the credit account to the debit account. */
function transfer<I extends { amountMinor: bigint }>(
  key: string,
  input: z.ZodType<I, I>,
  accounts: readonly AccountCode[],
  entry: (i: I) => { debit: [AccountCode, string | null]; credit: [AccountCode, string | null] },
  example: { name: string; input: I; lines: readonly RuleLine[] },
  productionGate: ProductionGate = 'ALWAYS_POSTS',
) {
  return defineRule<I>({
    key,
    version: 1,
    kind: key,
    sourceType: OFFICE_CASH_SOURCE_TYPE,
    accounts,
    review: { status: 'DEVELOPMENT' },
    productionGate,
    input,
    build: (i) => {
      const { debit, credit } = entry(i);
      return [
        ...line(debit[0], debit[1], 'DEBIT', i.amountMinor),
        ...line(credit[0], credit[1], 'CREDIT', i.amountMinor),
      ];
    },
    examples: [{ ...example, currencyExponent: 2 }],
  });
}

const plain = z.strictObject({ amountMinor: amount });
const ofCourier = z.strictObject({ courierId: id, amountMinor: amount });

/** D-173a: the office cash leaves for the bank and is in transit, not in the bank. */
export const DEPOSIT_SENT = transfer(
  'office.deposit_sent',
  plain,
  ['cash_in_transit', 'platform_cash'],
  () => ({ debit: ['cash_in_transit', null], credit: ['platform_cash', null] }),
  {
    name: '100000 leaves the office for the bank',
    input: { amountMinor: 100000n },
    lines: [l('cash_in_transit', 'DEBIT', 100000n), l('platform_cash', 'CREDIT', 100000n)],
  },
);

/**
 * D-173a: the bank's evidence. What the bank counted reaches the bank, what it handed back returns
 * to the office, and what is in neither is held in suspense until two people review it.
 */
export const DEPOSIT_CONFIRMED = defineRule({
  key: 'office.deposit_confirmed',
  version: 1,
  kind: 'office.deposit_confirmed',
  sourceType: OFFICE_CASH_SOURCE_TYPE,
  accounts: ['bank_clearing', 'platform_cash', 'office_cash_suspense', 'cash_in_transit'],
  review: { status: 'DEVELOPMENT' },
  productionGate: 'ALWAYS_POSTS',
  input: z.strictObject({ bankReceivedMinor: part, returnedMinor: part, shortMinor: part }),
  build: ({ bankReceivedMinor, returnedMinor, shortMinor }) => [
    ...line('bank_clearing', null, 'DEBIT', bankReceivedMinor),
    ...line('platform_cash', null, 'DEBIT', returnedMinor),
    ...line('office_cash_suspense', null, 'DEBIT', shortMinor),
    ...line('cash_in_transit', null, 'CREDIT', bankReceivedMinor + returnedMinor + shortMinor),
  ],
  examples: [
    {
      name: 'The bank counts 99000 of 100000 and hands 500 back',
      input: { bankReceivedMinor: 99000n, returnedMinor: 500n, shortMinor: 500n },
      currencyExponent: 2,
      lines: [
        l('bank_clearing', 'DEBIT', 99000n),
        l('platform_cash', 'DEBIT', 500n),
        l('office_cash_suspense', 'DEBIT', 500n),
        l('cash_in_transit', 'CREDIT', 100000n),
      ],
    },
  ],
});

/** D-173b: a short count waits in suspense. */
export const COUNT_SHORT = transfer(
  'office.count_short',
  plain,
  ['office_cash_suspense', 'platform_cash'],
  () => ({ debit: ['office_cash_suspense', null], credit: ['platform_cash', null] }),
  {
    name: 'the count is 2000 short',
    input: { amountMinor: 2000n },
    lines: [l('office_cash_suspense', 'DEBIT', 2000n), l('platform_cash', 'CREDIT', 2000n)],
  },
);

/** D-173c: a count over is held as a liability, never income. */
export const COUNT_OVER = transfer(
  'office.count_over',
  plain,
  ['platform_cash', 'office_overage_held'],
  () => ({ debit: ['platform_cash', null], credit: ['office_overage_held', null] }),
  {
    name: 'the count is 700 over',
    input: { amountMinor: 700n },
    lines: [l('platform_cash', 'DEBIT', 700n), l('office_overage_held', 'CREDIT', 700n)],
  },
);

/** D-173b: the reviewed shortage is a loss. */
export const SHORTAGE_LOSS = transfer(
  'office.shortage_loss',
  plain,
  ['expense_cash_loss', 'office_cash_suspense'],
  () => ({ debit: ['expense_cash_loss', null], credit: ['office_cash_suspense', null] }),
  {
    name: 'a shortage of 2000 is a loss',
    input: { amountMinor: 2000n },
    lines: [l('expense_cash_loss', 'DEBIT', 2000n), l('office_cash_suspense', 'CREDIT', 2000n)],
  },
  'NEEDS_APPROVAL',
);

/** D-173b: with proven fault, the reviewed shortage is that person's debt. */
export const SHORTAGE_EMPLOYEE_DEBT = transfer(
  'office.shortage_employee_debt',
  z.strictObject({ employeeId: id, amountMinor: amount }),
  ['employee_receivable', 'office_cash_suspense'],
  ({ employeeId }) => ({
    debit: ['employee_receivable', employeeId],
    credit: ['office_cash_suspense', null],
  }),
  {
    name: 'a shortage of 2000 is an employee debt',
    input: { employeeId: E, amountMinor: 2000n },
    lines: [
      l('employee_receivable', 'DEBIT', 2000n, E),
      l('office_cash_suspense', 'CREDIT', 2000n),
    ],
  },
  'NEEDS_APPROVAL',
);

/** D-173c: money held from a count goes back to its owner. */
export const OVERAGE_RETURNED = transfer(
  'office.overage_returned',
  plain,
  ['office_overage_held', 'platform_cash'],
  () => ({ debit: ['office_overage_held', null], credit: ['platform_cash', null] }),
  {
    name: '700 held is paid to its owner',
    input: { amountMinor: 700n },
    lines: [l('office_overage_held', 'DEBIT', 700n), l('platform_cash', 'CREDIT', 700n)],
  },
);

/** D-173d: a courier repays a reviewed debt in cash. */
export const DEBT_REPAID = transfer(
  'office.debt_repaid',
  ofCourier,
  ['platform_cash', 'courier_receivable'],
  ({ courierId }) => ({
    debit: ['platform_cash', null],
    credit: ['courier_receivable', courierId],
  }),
  {
    name: 'a courier repays 3000',
    input: { courierId: C, amountMinor: 3000n },
    lines: [l('platform_cash', 'DEBIT', 3000n), l('courier_receivable', 'CREDIT', 3000n, C)],
  },
);

/** D-173e: missing cash brought before the review reduces the shortage in suspense. */
export const SHORTAGE_BROUGHT = defineRule({
  key: 'office.shortage_brought',
  version: 1,
  kind: 'office.shortage_brought',
  sourceType: OFFICE_CASH_SOURCE_TYPE,
  accounts: ['platform_cash', 'cash_remittance_suspense', 'cash_collection_suspense'],
  review: { status: 'DEVELOPMENT' },
  productionGate: 'ALWAYS_POSTS',
  input: z.strictObject({ source: z.enum(['REMITTANCE', 'COLLECTION']), amountMinor: amount }),
  build: ({ source, amountMinor }) => [
    ...line('platform_cash', null, 'DEBIT', amountMinor),
    ...line(
      source === 'REMITTANCE' ? 'cash_remittance_suspense' : 'cash_collection_suspense',
      null,
      'CREDIT',
      amountMinor,
    ),
  ],
  examples: [
    {
      name: '1500 of a remittance shortage is brought',
      input: { source: 'REMITTANCE', amountMinor: 1500n },
      currencyExponent: 2,
      lines: [l('platform_cash', 'DEBIT', 1500n), l('cash_remittance_suspense', 'CREDIT', 1500n)],
    },
  ],
});

/** D-173f: extra cash from a courier is held as a liability. */
export const EXTRA_CASH_RECEIVED = transfer(
  'office.extra_cash_received',
  ofCourier,
  ['platform_cash', 'courier_extra_cash_held'],
  ({ courierId }) => ({
    debit: ['platform_cash', null],
    credit: ['courier_extra_cash_held', courierId],
  }),
  {
    name: 'a courier brings 400 too much',
    input: { courierId: C, amountMinor: 400n },
    lines: [l('platform_cash', 'DEBIT', 400n), l('courier_extra_cash_held', 'CREDIT', 400n, C)],
  },
);

/** D-173f: the held extra is paid out to its owner. */
export const EXTRA_CASH_RELEASED = transfer(
  'office.extra_cash_released',
  ofCourier,
  ['courier_extra_cash_held', 'platform_cash'],
  ({ courierId }) => ({
    debit: ['courier_extra_cash_held', courierId],
    credit: ['platform_cash', null],
  }),
  {
    name: '400 held is paid to its owner',
    input: { courierId: C, amountMinor: 400n },
    lines: [l('courier_extra_cash_held', 'DEBIT', 400n, C), l('platform_cash', 'CREDIT', 400n)],
  },
);

const transferInput = z.strictObject({ place, amountMinor: amount });

/** D-173g, D-074h: the platform's own money moves to the company books. */
export const COMPANY_TRANSFER_OUT = transfer<z.infer<typeof transferInput>>(
  'office.company_transfer_out',
  transferInput,
  ['company_books_account', 'platform_cash', 'bank_clearing'],
  ({ place: p }) => ({
    debit: ['company_books_account', null],
    credit: [placeAccount(p), null],
  }),
  {
    name: '5000 leaves the bank for the company books',
    input: { place: 'BANK', amountMinor: 5000n },
    lines: [l('company_books_account', 'DEBIT', 5000n), l('bank_clearing', 'CREDIT', 5000n)],
  },
);

/** D-173g: money received from the company books. */
export const COMPANY_TRANSFER_IN = transfer<z.infer<typeof transferInput>>(
  'office.company_transfer_in',
  transferInput,
  ['company_books_account', 'platform_cash', 'bank_clearing'],
  ({ place: p }) => ({
    debit: [placeAccount(p), null],
    credit: ['company_books_account', null],
  }),
  {
    name: '5000 arrives in the office from the company books',
    input: { place: 'OFFICE', amountMinor: 5000n },
    lines: [l('platform_cash', 'DEBIT', 5000n), l('company_books_account', 'CREDIT', 5000n)],
  },
);

/** D-173h: a bank charge not linked to a payout. */
export const BANK_CHARGE = transfer(
  'office.bank_charge',
  plain,
  ['expense_bank_charges', 'bank_clearing'],
  () => ({ debit: ['expense_bank_charges', null], credit: ['bank_clearing', null] }),
  {
    name: 'a monthly account fee of 250',
    input: { amountMinor: 250n },
    lines: [l('expense_bank_charges', 'DEBIT', 250n), l('bank_clearing', 'CREDIT', 250n)],
  },
);

export const OFFICE_CASH_RULES = [
  DEPOSIT_SENT,
  DEPOSIT_CONFIRMED,
  COUNT_SHORT,
  COUNT_OVER,
  SHORTAGE_LOSS,
  SHORTAGE_EMPLOYEE_DEBT,
  OVERAGE_RETURNED,
  DEBT_REPAID,
  SHORTAGE_BROUGHT,
  EXTRA_CASH_RECEIVED,
  EXTRA_CASH_RELEASED,
  COMPANY_TRANSFER_OUT,
  COMPANY_TRANSFER_IN,
  BANK_CHARGE,
] as const;
