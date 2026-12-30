import { z } from 'zod';
import { defineRule, line } from './rule.js';

/**
 * Settlement statement normalisation, version 1 (T-SETTLEMENT-004 R5; settlement-lifecycle §3.1
 * N11 and §4.4). At approval it offsets a merchant's payable against their receivable so that the
 * statement's whole position sits in one account. The settlement module decides the amount; this
 * rule only shapes the lines. A development rule: not reviewed by an accountant.
 */

const M = 'merchant-1';

const input = z.strictObject({
  merchantId: z.string().min(1),
  /** Positive: Dr merchant_payable / Cr merchant_receivable. Negative: the reverse. */
  offsetMinor: z.bigint(),
});

const lines = (merchantId: string, offsetMinor: bigint) => {
  const amount = offsetMinor < 0n ? -offsetMinor : offsetMinor;
  return [
    ...line('merchant_payable', merchantId, offsetMinor > 0n ? 'DEBIT' : 'CREDIT', amount),
    ...line('merchant_receivable', merchantId, offsetMinor > 0n ? 'CREDIT' : 'DEBIT', amount),
  ];
};

export const SETTLEMENT_NORMALISED_MERCHANT = defineRule({
  key: 'settlement.normalised.merchant',
  version: 1,
  kind: 'settlement.normalised',
  sourceType: 'settlement_statement',
  accounts: ['merchant_payable', 'merchant_receivable'],
  review: { status: 'DEVELOPMENT' },
  productionGate: 'NEEDS_APPROVAL',
  input,
  build: ({ merchantId, offsetMinor }) => lines(merchantId, offsetMinor),
  examples: [
    {
      name: 'N11: payable 15000 offsets the receivable',
      input: { merchantId: M, offsetMinor: 15_000n },
      currencyExponent: 2,
      lines: [
        { code: 'merchant_payable', ownerId: M, side: 'DEBIT', amountMinor: 15_000n },
        { code: 'merchant_receivable', ownerId: M, side: 'CREDIT', amountMinor: 15_000n },
      ],
    },
    {
      name: 'a negative offset reverses the sides',
      input: { merchantId: M, offsetMinor: -2000n },
      currencyExponent: 2,
      lines: [
        { code: 'merchant_payable', ownerId: M, side: 'CREDIT', amountMinor: 2000n },
        { code: 'merchant_receivable', ownerId: M, side: 'DEBIT', amountMinor: 2000n },
      ],
    },
  ],
});

/**
 * N12/N13: a confirmed manual payout (R6). One debit line per statement allocation, so each line
 * can be claimed by its statement, and one credit to the account the money left.
 */
const payoutInput = z.strictObject({
  party: z.enum(['MERCHANT', 'COURIER']),
  partyId: z.string().min(1),
  /** In allocation order; the debit lines keep it. */
  allocationsMinor: z.array(z.bigint().positive()).min(1).max(50),
});
type PayoutInput = z.infer<typeof payoutInput>;

const payoutLines = (source: 'bank_clearing' | 'platform_cash', p: PayoutInput) => {
  const payable = p.party === 'MERCHANT' ? 'merchant_payable' : 'courier_payable';
  const total = p.allocationsMinor.reduce((sum, amount) => sum + amount, 0n);
  return [
    ...p.allocationsMinor.flatMap((amount) => line(payable, p.partyId, 'DEBIT', amount)),
    ...line(source, null, 'CREDIT', total),
  ];
};

export const PAYOUT_SETTLED_BANK = defineRule<PayoutInput>({
  key: 'payout.settled.bank',
  version: 1,
  kind: 'payout.settled',
  sourceType: 'settlement_payout',
  accounts: ['merchant_payable', 'courier_payable', 'bank_clearing'],
  review: { status: 'DEVELOPMENT' },
  productionGate: 'ALWAYS_POSTS',
  input: payoutInput,
  build: (p) => payoutLines('bank_clearing', p),
  examples: [
    {
      name: 'N12: partial bank payout of 150000 to a merchant',
      input: { party: 'MERCHANT', partyId: M, allocationsMinor: [150_000n] },
      currencyExponent: 2,
      lines: [
        { code: 'merchant_payable', ownerId: M, side: 'DEBIT', amountMinor: 150_000n },
        { code: 'bank_clearing', ownerId: null, side: 'CREDIT', amountMinor: 150_000n },
      ],
    },
    {
      name: 'N12: two statements, equal amounts, one line each',
      input: { party: 'MERCHANT', partyId: M, allocationsMinor: [500n, 500n] },
      currencyExponent: 2,
      lines: [
        { code: 'merchant_payable', ownerId: M, side: 'DEBIT', amountMinor: 500n },
        { code: 'merchant_payable', ownerId: M, side: 'DEBIT', amountMinor: 500n },
        { code: 'bank_clearing', ownerId: null, side: 'CREDIT', amountMinor: 1000n },
      ],
    },
  ],
});

/**
 * N12 for a payout a provider confirmed (R7, D-041). Same lines as the bank rule: the provider's
 * balance is not a separate account in the chart, so the money leaves `bank_clearing`. Whether a
 * provider needs its own clearing account is an accounting-review question.
 */
export const PAYOUT_SETTLED_PROVIDER = defineRule<PayoutInput>({
  key: 'payout.settled.provider',
  version: 1,
  kind: 'payout.settled',
  sourceType: 'settlement_payout',
  accounts: ['merchant_payable', 'courier_payable', 'bank_clearing'],
  review: { status: 'DEVELOPMENT' },
  productionGate: 'ALWAYS_POSTS',
  input: payoutInput,
  build: (p) => payoutLines('bank_clearing', p),
  examples: [
    {
      name: 'N12: a provider paid 150000 to a merchant',
      input: { party: 'MERCHANT', partyId: M, allocationsMinor: [150_000n] },
      currencyExponent: 2,
      lines: [
        { code: 'merchant_payable', ownerId: M, side: 'DEBIT', amountMinor: 150_000n },
        { code: 'bank_clearing', ownerId: null, side: 'CREDIT', amountMinor: 150_000n },
      ],
    },
  ],
});

export const PAYOUT_SETTLED_CASH = defineRule<PayoutInput>({
  key: 'payout.settled.cash',
  version: 1,
  kind: 'payout.settled',
  sourceType: 'settlement_payout',
  accounts: ['merchant_payable', 'courier_payable', 'platform_cash'],
  review: { status: 'DEVELOPMENT' },
  productionGate: 'ALWAYS_POSTS',
  input: payoutInput,
  build: (p) => payoutLines('platform_cash', p),
  examples: [
    {
      name: 'N13: courier earnings paid in cash at the office',
      input: { party: 'COURIER', partyId: 'courier-1', allocationsMinor: [65_000n] },
      currencyExponent: 2,
      lines: [
        { code: 'courier_payable', ownerId: 'courier-1', side: 'DEBIT', amountMinor: 65_000n },
        { code: 'platform_cash', ownerId: null, side: 'CREDIT', amountMinor: 65_000n },
      ],
    },
  ],
});

/**
 * N14: the fee of a confirmed payout, borne by the platform (R7, D-041). Posted only from a
 * confirmed fee (provider data or a bank statement line), never an estimate. Both accounts are the
 * platform's, so no statement claims it. Whether the platform bears it is D-041.
 */
export const PAYOUT_FEE_PLATFORM = defineRule({
  key: 'payout.fee.platform',
  version: 1,
  kind: 'payout.fee',
  sourceType: 'settlement_payout',
  accounts: ['expense_processing_fees', 'bank_clearing'],
  review: { status: 'DEVELOPMENT' },
  productionGate: 'ALWAYS_POSTS',
  input: z.strictObject({ amountMinor: z.bigint().positive() }),
  build: ({ amountMinor }) => [
    ...line('expense_processing_fees', null, 'DEBIT', amountMinor),
    ...line('bank_clearing', null, 'CREDIT', amountMinor),
  ],
  examples: [
    {
      name: 'N14: a payout fee of 500',
      input: { amountMinor: 500n },
      currencyExponent: 2,
      lines: [
        { code: 'expense_processing_fees', ownerId: null, side: 'DEBIT', amountMinor: 500n },
        { code: 'bank_clearing', ownerId: null, side: 'CREDIT', amountMinor: 500n },
      ],
    },
  ],
});

/** N15: money received from a merchant who owes the platform (R6, D-042). */
const collectionInput = z.strictObject({
  merchantId: z.string().min(1),
  amountMinor: z.bigint().positive(),
});

const collectionRule = (channel: 'bank' | 'cash', into: 'bank_clearing' | 'platform_cash') =>
  defineRule({
    key: `settlement.collection_received.${channel}`,
    version: 1,
    kind: 'settlement.collection_received',
    sourceType: 'settlement_collection',
    accounts: [into, 'merchant_receivable'],
    review: { status: 'DEVELOPMENT' },
    productionGate: 'ALWAYS_POSTS',
    input: collectionInput,
    // The receivable line is second: its entry is claimed by the statement.
    build: ({ merchantId, amountMinor }) => [
      ...line(into, null, 'DEBIT', amountMinor),
      ...line('merchant_receivable', merchantId, 'CREDIT', amountMinor),
    ],
    examples: [
      {
        name: `N15: 21793 collected by ${channel}`,
        input: { merchantId: M, amountMinor: 21_793n },
        currencyExponent: 2,
        lines: [
          { code: into, ownerId: null, side: 'DEBIT', amountMinor: 21_793n },
          { code: 'merchant_receivable', ownerId: M, side: 'CREDIT', amountMinor: 21_793n },
        ],
      },
    ],
  });

export const COLLECTION_RECEIVED_BANK = collectionRule('bank', 'bank_clearing');
export const COLLECTION_RECEIVED_CASH = collectionRule('cash', 'platform_cash');

export const SETTLEMENT_RULES = [
  SETTLEMENT_NORMALISED_MERCHANT,
  PAYOUT_SETTLED_BANK,
  PAYOUT_SETTLED_PROVIDER,
  PAYOUT_SETTLED_CASH,
  PAYOUT_FEE_PLATFORM,
  COLLECTION_RECEIVED_BANK,
  COLLECTION_RECEIVED_CASH,
] as const;
