import { z } from 'zod';
import { defineRule, line, type RuleLine } from './rule.js';

/**
 * Refunds of a wrong or missing item on a delivered cash order (T-PAYMENT-009, D-074c, D-173i,
 * D-173j), version 1. DEVELOPMENT rules: no accountant has approved them. A result of "not proved"
 * has no entry. The store is debited the same way whether or not it was already paid: the next
 * statement carries what it then owes (D-173k). Paying the customer is `refund.disbursed.cash`.
 */

const id = z.string().min(1);
const positive = z.bigint().refine((v) => v > 0n, 'must be positive');
const nonNegative = z.bigint().refine((v) => v >= 0n, 'must not be negative');
const C = 'customer-1';
const M = 'merchant-1';

const storeSchema = z
  .strictObject({
    customerId: id,
    merchantId: id,
    /** The item (and, for a wholly wrong order, the delivery fee) less the commission. */
    merchantDebitMinor: nonNegative,
    /** The commission on the refunded item, given back (D-173i). */
    commissionMinor: nonNegative,
  })
  .refine((i) => i.merchantDebitMinor + i.commissionMinor > 0n, 'nothing to refund');
type Store = z.infer<typeof storeSchema>;

/** Store at fault: Dr merchant_payable, Dr revenue_commission / Cr refunds_payable. */
export const REFUND_LIABILITY_ITEM_CLAIM_STORE = defineRule({
  key: 'refund.liability.item_claim_store',
  version: 1,
  kind: 'refund.liability',
  sourceType: 'refund',
  accounts: ['merchant_payable', 'revenue_commission', 'refunds_payable'],
  review: { status: 'DEVELOPMENT' },
  productionGate: 'NEEDS_APPROVAL',
  input: storeSchema,
  build: (i: Store): RuleLine[] => [
    ...line('merchant_payable', i.merchantId, 'DEBIT', i.merchantDebitMinor),
    ...line('revenue_commission', null, 'DEBIT', i.commissionMinor),
    ...line('refunds_payable', i.customerId, 'CREDIT', i.merchantDebitMinor + i.commissionMinor),
  ],
  examples: [
    {
      name: 'item 10000 with 15% commission, store at fault',
      input: { customerId: C, merchantId: M, merchantDebitMinor: 8500n, commissionMinor: 1500n },
      currencyExponent: 2,
      lines: [
        { code: 'merchant_payable', ownerId: M, side: 'DEBIT', amountMinor: 8500n },
        { code: 'revenue_commission', ownerId: null, side: 'DEBIT', amountMinor: 1500n },
        { code: 'refunds_payable', ownerId: C, side: 'CREDIT', amountMinor: 10000n },
      ],
    },
  ],
});

const platformSchema = z.strictObject({ customerId: id, amountMinor: positive });
type Platform = z.infer<typeof platformSchema>;

/** Platform at fault, or goodwill: Dr expense_customer_refunds / Cr refunds_payable (D-173j). */
export const REFUND_LIABILITY_ITEM_CLAIM_PLATFORM = defineRule({
  key: 'refund.liability.item_claim_platform',
  version: 1,
  kind: 'refund.liability',
  sourceType: 'refund',
  accounts: ['expense_customer_refunds', 'refunds_payable'],
  review: { status: 'DEVELOPMENT' },
  productionGate: 'NEEDS_APPROVAL',
  input: platformSchema,
  build: (i: Platform): RuleLine[] => [
    ...line('expense_customer_refunds', null, 'DEBIT', i.amountMinor),
    ...line('refunds_payable', i.customerId, 'CREDIT', i.amountMinor),
  ],
  examples: [
    {
      name: 'item 10000, platform at fault',
      input: { customerId: C, amountMinor: 10000n },
      currencyExponent: 2,
      lines: [
        { code: 'expense_customer_refunds', ownerId: null, side: 'DEBIT', amountMinor: 10000n },
        { code: 'refunds_payable', ownerId: C, side: 'CREDIT', amountMinor: 10000n },
      ],
    },
  ],
});

export const CLAIM_RULES = [
  REFUND_LIABILITY_ITEM_CLAIM_STORE,
  REFUND_LIABILITY_ITEM_CLAIM_PLATFORM,
] as const;
