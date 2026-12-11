import { z } from 'zod';
import { DomainError } from '../../../../common/errors/domain-error.js';
import { defineRule, line, type RuleLine } from './rule.js';

/**
 * Online refund and unapplied-capture posting rules, version 1 (T-PAYMENT-004, docs/payment-lifecycle.md
 * §8: P4, P5, P9, P10, P11a, P11b). DEVELOPMENT rules: not reviewed by an accountant, not for real money
 * (D-012/D-013). `refunds_payable` belongs to the customer, so each rule takes the customer id.
 * The liability of a refund chain is posted once, by its first refund; a superseding refund or a
 * retry posts only its own disbursement (P5).
 */

const refused = (issue: string) =>
  new DomainError(
    'RULE_VIOLATION',
    'ONLINE_POSTING_UNSUPPORTED',
    'This refund cannot be recorded in the books yet.',
    [{ issue }],
  );

const id = z.string().min(1);
const positive = z.bigint().refine((v) => v > 0n, 'must be positive');
const nonNegative = z.bigint().refine((v) => v >= 0n, 'must not be negative');
const simple = z.strictObject({ customerId: id, amountMinor: positive });
type Simple = z.infer<typeof simple>;
const C = 'customer-1';

/** P4 / P8a: the order was paid but not completed. Dr customer_prepayments / Cr refunds_payable. */
export const REFUND_LIABILITY_PREPAYMENT = defineRule({
  key: 'refund.liability.prepayment',
  version: 1,
  kind: 'refund.liability',
  sourceType: 'refund',
  accounts: ['customer_prepayments', 'refunds_payable'],
  review: { status: 'DEVELOPMENT' },
  input: simple,
  build: (i: Simple): RuleLine[] => [
    ...line('customer_prepayments', null, 'DEBIT', i.amountMinor),
    ...line('refunds_payable', i.customerId, 'CREDIT', i.amountMinor),
  ],
  examples: [
    {
      name: 'P4: full refund before completion (309950)',
      input: { customerId: C, amountMinor: 309950n },
      currencyExponent: 2,
      lines: [
        { code: 'customer_prepayments', ownerId: null, side: 'DEBIT', amountMinor: 309950n },
        { code: 'refunds_payable', ownerId: C, side: 'CREDIT', amountMinor: 309950n },
      ],
    },
    {
      name: 'P8a: amendment refund 108466',
      input: { customerId: C, amountMinor: 108466n },
      currencyExponent: 2,
      lines: [
        { code: 'customer_prepayments', ownerId: null, side: 'DEBIT', amountMinor: 108466n },
        { code: 'refunds_payable', ownerId: C, side: 'CREDIT', amountMinor: 108466n },
      ],
    },
  ],
});

const p9Schema = z.strictObject({
  customerId: id,
  merchantId: id,
  /** The refund the customer receives. */
  refundMinor: positive,
  /** Who bears it is D-032: the approver states every part; there is no default. */
  merchantPayableReversalMinor: nonNegative,
  commissionReversalMinor: nonNegative,
  deliveryFeeReversalMinor: nonNegative,
  /** Platform-funded discount that no longer applies to the refunded lines (credit). */
  platformDiscountReversalMinor: nonNegative,
  /** Borne by the platform with no counterpart (expense_merchant_compensation). */
  platformAbsorbedMinor: nonNegative,
});
type P9 = z.infer<typeof p9Schema>;

/**
 * P9: a manual refund after completion. Dr merchant_payable, revenue_commission,
 * revenue_delivery_fee, expense_merchant_compensation; Cr expense_platform_discount, refunds_payable.
 * The debits must equal the refund plus the discount reversal: otherwise the approval is refused.
 */
export const REFUND_LIABILITY_COMPLETED = defineRule({
  key: 'refund.liability.completed',
  version: 1,
  kind: 'refund.liability',
  sourceType: 'refund',
  accounts: [
    'merchant_payable',
    'revenue_commission',
    'revenue_delivery_fee',
    'expense_merchant_compensation',
    'expense_platform_discount',
    'refunds_payable',
  ],
  review: { status: 'DEVELOPMENT' },
  input: p9Schema,
  build: (i: P9): RuleLine[] => {
    const debits =
      i.merchantPayableReversalMinor +
      i.commissionReversalMinor +
      i.deliveryFeeReversalMinor +
      i.platformAbsorbedMinor;
    if (debits !== i.refundMinor + i.platformDiscountReversalMinor) {
      throw refused('the allocation does not add up to the refund plus the discount reversal');
    }
    return [
      ...line('merchant_payable', i.merchantId, 'DEBIT', i.merchantPayableReversalMinor),
      ...line('revenue_commission', null, 'DEBIT', i.commissionReversalMinor),
      ...line('revenue_delivery_fee', null, 'DEBIT', i.deliveryFeeReversalMinor),
      ...line('expense_merchant_compensation', null, 'DEBIT', i.platformAbsorbedMinor),
      ...line('expense_platform_discount', null, 'CREDIT', i.platformDiscountReversalMinor),
      ...line('refunds_payable', i.customerId, 'CREDIT', i.refundMinor),
    ];
  },
  examples: [
    {
      name: 'P9: refund of line L2 after completion (108466)',
      input: {
        customerId: C,
        merchantId: 'merchant-1',
        refundMinor: 108466n,
        merchantPayableReversalMinor: 98210n,
        commissionReversalMinor: 17331n,
        deliveryFeeReversalMinor: 0n,
        platformDiscountReversalMinor: 7075n,
        platformAbsorbedMinor: 0n,
      },
      currencyExponent: 2,
      lines: [
        { code: 'merchant_payable', ownerId: 'merchant-1', side: 'DEBIT', amountMinor: 98210n },
        { code: 'revenue_commission', ownerId: null, side: 'DEBIT', amountMinor: 17331n },
        { code: 'expense_platform_discount', ownerId: null, side: 'CREDIT', amountMinor: 7075n },
        { code: 'refunds_payable', ownerId: C, side: 'CREDIT', amountMinor: 108466n },
      ],
    },
    {
      name: 'Goodwill refund borne by the platform (10000)',
      input: {
        customerId: C,
        merchantId: 'merchant-1',
        refundMinor: 10000n,
        merchantPayableReversalMinor: 0n,
        commissionReversalMinor: 0n,
        deliveryFeeReversalMinor: 0n,
        platformDiscountReversalMinor: 0n,
        platformAbsorbedMinor: 10000n,
      },
      currencyExponent: 2,
      lines: [
        {
          code: 'expense_merchant_compensation',
          ownerId: null,
          side: 'DEBIT',
          amountMinor: 10000n,
        },
        { code: 'refunds_payable', ownerId: C, side: 'CREDIT', amountMinor: 10000n },
      ],
    },
  ],
});

/** P11b: an unidentified capture that is now refunded. Dr unapplied_provider_receipts / Cr refunds_payable. */
export const REFUND_LIABILITY_UNAPPLIED_RECEIPT = defineRule({
  key: 'refund.liability.unapplied_receipt',
  version: 1,
  kind: 'refund.liability',
  sourceType: 'refund',
  accounts: ['unapplied_provider_receipts', 'refunds_payable'],
  review: { status: 'DEVELOPMENT' },
  input: simple,
  build: (i: Simple): RuleLine[] => [
    ...line('unapplied_provider_receipts', null, 'DEBIT', i.amountMinor),
    ...line('refunds_payable', i.customerId, 'CREDIT', i.amountMinor),
  ],
  examples: [
    {
      name: 'P11b: the receipt is refunded (309950)',
      input: { customerId: C, amountMinor: 309950n },
      currencyExponent: 2,
      lines: [
        {
          code: 'unapplied_provider_receipts',
          ownerId: null,
          side: 'DEBIT',
          amountMinor: 309950n,
        },
        { code: 'refunds_payable', ownerId: C, side: 'CREDIT', amountMinor: 309950n },
      ],
    },
  ],
});

/** P10: an identified UNAPPLIED capture. Dr payment_provider_clearing / Cr refunds_payable. */
export const ONLINE_UNAPPLIED_CAPTURE = defineRule({
  key: 'online.unapplied_capture',
  version: 1,
  kind: 'online.unapplied_capture',
  sourceType: 'payment_attempt',
  accounts: ['payment_provider_clearing', 'refunds_payable'],
  review: { status: 'DEVELOPMENT' },
  input: simple,
  build: (i: Simple): RuleLine[] => [
    ...line('payment_provider_clearing', null, 'DEBIT', i.amountMinor),
    ...line('refunds_payable', i.customerId, 'CREDIT', i.amountMinor),
  ],
  examples: [
    {
      name: 'P10: late capture, identified (309950)',
      input: { customerId: C, amountMinor: 309950n },
      currencyExponent: 2,
      lines: [
        { code: 'payment_provider_clearing', ownerId: null, side: 'DEBIT', amountMinor: 309950n },
        { code: 'refunds_payable', ownerId: C, side: 'CREDIT', amountMinor: 309950n },
      ],
    },
  ],
});

const receiptSchema = z.strictObject({ amountMinor: positive });

/** P11a: an unidentified or mismatched capture. Dr payment_provider_clearing / Cr unapplied_provider_receipts. */
export const ONLINE_UNAPPLIED_RECEIPT = defineRule({
  key: 'online.unapplied_receipt',
  version: 1,
  kind: 'online.unapplied_receipt',
  sourceType: 'payment_attempt',
  accounts: ['payment_provider_clearing', 'unapplied_provider_receipts'],
  review: { status: 'DEVELOPMENT' },
  input: receiptSchema,
  build: (i: z.infer<typeof receiptSchema>): RuleLine[] => [
    ...line('payment_provider_clearing', null, 'DEBIT', i.amountMinor),
    ...line('unapplied_provider_receipts', null, 'CREDIT', i.amountMinor),
  ],
  examples: [
    {
      name: 'P11a: capture that does not match its attempt (309950)',
      input: { amountMinor: 309950n },
      currencyExponent: 2,
      lines: [
        { code: 'payment_provider_clearing', ownerId: null, side: 'DEBIT', amountMinor: 309950n },
        {
          code: 'unapplied_provider_receipts',
          ownerId: null,
          side: 'CREDIT',
          amountMinor: 309950n,
        },
      ],
    },
  ],
});

/** P5: the provider confirmed the refund. Dr refunds_payable / Cr payment_provider_clearing. */
export const REFUND_DISBURSED = defineRule({
  key: 'refund.disbursed',
  version: 1,
  kind: 'refund.disbursed',
  sourceType: 'refund',
  accounts: ['refunds_payable', 'payment_provider_clearing'],
  review: { status: 'DEVELOPMENT' },
  input: simple,
  build: (i: Simple): RuleLine[] => [
    ...line('refunds_payable', i.customerId, 'DEBIT', i.amountMinor),
    ...line('payment_provider_clearing', null, 'CREDIT', i.amountMinor),
  ],
  examples: [
    {
      name: 'P5: refund succeeded (309950)',
      input: { customerId: C, amountMinor: 309950n },
      currencyExponent: 2,
      lines: [
        { code: 'refunds_payable', ownerId: C, side: 'DEBIT', amountMinor: 309950n },
        { code: 'payment_provider_clearing', ownerId: null, side: 'CREDIT', amountMinor: 309950n },
      ],
    },
  ],
});

export const ONLINE_REFUND_RULES = [
  REFUND_LIABILITY_PREPAYMENT,
  REFUND_LIABILITY_COMPLETED,
  REFUND_LIABILITY_UNAPPLIED_RECEIPT,
  ONLINE_UNAPPLIED_CAPTURE,
  ONLINE_UNAPPLIED_RECEIPT,
  REFUND_DISBURSED,
] as const;
