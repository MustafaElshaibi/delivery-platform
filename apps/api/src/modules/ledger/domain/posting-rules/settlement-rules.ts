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

export const SETTLEMENT_RULES = [SETTLEMENT_NORMALISED_MERCHANT] as const;
