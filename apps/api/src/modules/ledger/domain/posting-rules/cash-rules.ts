import { z } from 'zod';
import { DomainError } from '../../../../common/errors/domain-error.js';
import { defineRule, line, type RuleLine } from './rule.js';

/**
 * Cash custody posting rules, version 1 (T-PAY-CASH-003; D-012, D-013;
 * docs/payments-and-settlements.md §3–§4). They are the former `payments/domain/cash-postings.ts`
 * builders, moved unchanged (ADR-0038). Development rules: not reviewed by an accountant and not
 * for real money until that review (D-013 condition).
 */

export const postingRefused = (issue: string) =>
  new DomainError(
    'RULE_VIOLATION',
    'CASH_POSTING_UNSUPPORTED',
    'This delivery cannot be recorded in the books yet.',
    [{ issue }],
  );

const id = z.string().min(1);
const minor = z.bigint();

/** The order's financial snapshot and what the courier actually kept (§4.1, §4.5). */
const cashDeliveredSchema = z.strictObject({
  deliveryMode: z.enum(['PLATFORM_ONLY', 'STORE_ONLY', 'STORE_FIRST_THEN_PLATFORM']),
  merchantId: id,
  courierId: id,
  /** B: products and options after merchant-funded discounts. */
  commissionBaseMinor: minor,
  /** C: commission on B. */
  commissionMinor: minor,
  /** Dp: platform-funded discounts. */
  platformDiscountMinor: minor,
  /** F: customer delivery fee (the platform's with a platform courier). */
  deliveryFeeMinor: minor,
  serviceFeeMinor: minor,
  taxMinor: minor,
  /** E: exact payable. */
  exactPayableMinor: minor,
  /** ρ = R − E, signed: positive is a platform gain, negative a loss. */
  cashRoundingMinor: minor,
  /** R: the rounded cash due. */
  payableMinor: minor,
  /** K: cash the courier kept (after change). */
  collectedMinor: minor,
});
export type CashDeliveredInput = z.infer<typeof cashDeliveredSchema>;

/**
 * §4.1 platform courier, cash, with the §4.5 collection differences:
 *   Dr courier_cash_in_hand K; Dr expense_platform_discount Dp;
 *   Cr merchant_payable B − C; Cr revenue_commission C; Cr revenue_delivery_fee F;
 *   rounding ρ: Cr cash_rounding_result when ρ > 0, Dr when ρ < 0;
 *   K < R: Dr cash_collection_suspense R − K; K > R: Cr cash_overpayment_suspense K − R.
 * A disputed collection follows the same amounts (the dispute is in the payment and metadata).
 * Fails closed on anything these rules do not cover yet: merchant couriers (§4.2), service fees
 * and taxes (no approved accounts), and an inconsistent snapshot.
 */
function cashDeliveredLines(i: CashDeliveredInput): RuleLine[] {
  if (i.deliveryMode !== 'PLATFORM_ONLY') {
    throw postingRefused(`delivery mode ${i.deliveryMode} (merchant couriers, §4.2) is not built`);
  }
  if (i.serviceFeeMinor !== 0n || i.taxMinor !== 0n) {
    throw postingRefused('service fees and taxes have no approved accounts');
  }
  const nonNegative = [
    i.commissionBaseMinor,
    i.commissionMinor,
    i.platformDiscountMinor,
    i.deliveryFeeMinor,
    i.exactPayableMinor,
    i.payableMinor,
    i.collectedMinor,
  ];
  if (nonNegative.some((v) => v < 0n)) throw postingRefused('negative amount in the snapshot');
  if (i.commissionMinor > i.commissionBaseMinor) {
    throw postingRefused('commission exceeds its base');
  }
  if (
    i.exactPayableMinor !== i.commissionBaseMinor - i.platformDiscountMinor + i.deliveryFeeMinor ||
    i.payableMinor !== i.exactPayableMinor + i.cashRoundingMinor
  ) {
    throw postingRefused('the order totals do not add up');
  }
  const R = i.payableMinor;
  const K = i.collectedMinor;
  const rho = i.cashRoundingMinor;
  return [
    ...line('courier_cash_in_hand', i.courierId, 'DEBIT', K),
    ...line('expense_platform_discount', null, 'DEBIT', i.platformDiscountMinor),
    ...line('merchant_payable', i.merchantId, 'CREDIT', i.commissionBaseMinor - i.commissionMinor),
    ...line('revenue_commission', null, 'CREDIT', i.commissionMinor),
    ...line('revenue_delivery_fee', null, 'CREDIT', i.deliveryFeeMinor),
    ...line('cash_rounding_result', null, rho >= 0n ? 'CREDIT' : 'DEBIT', rho >= 0n ? rho : -rho),
    ...line('cash_collection_suspense', null, 'DEBIT', K < R ? R - K : 0n),
    ...line('cash_overpayment_suspense', null, 'CREDIT', K > R ? K - R : 0n),
  ];
}

const worked: CashDeliveredInput = {
  deliveryMode: 'PLATFORM_ONLY',
  merchantId: 'merchant-1',
  courierId: 'courier-1',
  commissionBaseMinor: 244950n,
  commissionMinor: 36743n,
  platformDiscountMinor: 15000n,
  deliveryFeeMinor: 80000n,
  serviceFeeMinor: 0n,
  taxMinor: 0n,
  exactPayableMinor: 309950n,
  cashRoundingMinor: 50n,
  payableMinor: 310000n,
  collectedMinor: 310000n,
};
const M = 'merchant-1';
const K = 'courier-1';

export const CASH_DELIVERED_PLATFORM_COURIER = defineRule({
  key: 'cash.delivery_collected.platform_courier',
  version: 1,
  kind: 'cash.delivery_collected',
  sourceType: 'payment',
  accounts: [
    'courier_cash_in_hand',
    'expense_platform_discount',
    'merchant_payable',
    'revenue_commission',
    'revenue_delivery_fee',
    'cash_rounding_result',
    'cash_collection_suspense',
    'cash_overpayment_suspense',
  ],
  review: { status: 'DEVELOPMENT' },
  productionGate: 'ALWAYS_POSTS',
  input: cashDeliveredSchema,
  build: cashDeliveredLines,
  examples: [
    {
      name: 'Worked example (payments-and-settlements §4): 325000 = 325000',
      input: worked,
      currencyExponent: 2,
      lines: [
        { code: 'courier_cash_in_hand', ownerId: K, side: 'DEBIT', amountMinor: 310000n },
        { code: 'expense_platform_discount', ownerId: null, side: 'DEBIT', amountMinor: 15000n },
        { code: 'merchant_payable', ownerId: M, side: 'CREDIT', amountMinor: 208207n },
        { code: 'revenue_commission', ownerId: null, side: 'CREDIT', amountMinor: 36743n },
        { code: 'revenue_delivery_fee', ownerId: null, side: 'CREDIT', amountMinor: 80000n },
        { code: 'cash_rounding_result', ownerId: null, side: 'CREDIT', amountMinor: 50n },
      ],
    },
    {
      name: 'Rounding loss, no platform discount',
      input: {
        ...worked,
        platformDiscountMinor: 0n,
        exactPayableMinor: 309940n,
        commissionBaseMinor: 229940n,
        cashRoundingMinor: -40n,
        payableMinor: 309900n,
        collectedMinor: 309900n,
      },
      currencyExponent: 2,
      lines: [
        { code: 'courier_cash_in_hand', ownerId: K, side: 'DEBIT', amountMinor: 309900n },
        { code: 'cash_rounding_result', ownerId: null, side: 'DEBIT', amountMinor: 40n },
        { code: 'merchant_payable', ownerId: M, side: 'CREDIT', amountMinor: 193197n },
        { code: 'revenue_commission', ownerId: null, side: 'CREDIT', amountMinor: 36743n },
        { code: 'revenue_delivery_fee', ownerId: null, side: 'CREDIT', amountMinor: 80000n },
      ],
    },
    {
      name: 'Short collection of 10000 goes to suspense',
      input: { ...worked, collectedMinor: 300000n },
      currencyExponent: 2,
      lines: [
        { code: 'courier_cash_in_hand', ownerId: K, side: 'DEBIT', amountMinor: 300000n },
        { code: 'expense_platform_discount', ownerId: null, side: 'DEBIT', amountMinor: 15000n },
        { code: 'cash_collection_suspense', ownerId: null, side: 'DEBIT', amountMinor: 10000n },
        { code: 'merchant_payable', ownerId: M, side: 'CREDIT', amountMinor: 208207n },
        { code: 'revenue_commission', ownerId: null, side: 'CREDIT', amountMinor: 36743n },
        { code: 'revenue_delivery_fee', ownerId: null, side: 'CREDIT', amountMinor: 80000n },
        { code: 'cash_rounding_result', ownerId: null, side: 'CREDIT', amountMinor: 50n },
      ],
    },
    {
      name: 'Overpayment of 10000 is held for a refund',
      input: { ...worked, collectedMinor: 320000n },
      currencyExponent: 2,
      lines: [
        { code: 'courier_cash_in_hand', ownerId: K, side: 'DEBIT', amountMinor: 320000n },
        { code: 'expense_platform_discount', ownerId: null, side: 'DEBIT', amountMinor: 15000n },
        { code: 'merchant_payable', ownerId: M, side: 'CREDIT', amountMinor: 208207n },
        { code: 'revenue_commission', ownerId: null, side: 'CREDIT', amountMinor: 36743n },
        { code: 'revenue_delivery_fee', ownerId: null, side: 'CREDIT', amountMinor: 80000n },
        { code: 'cash_rounding_result', ownerId: null, side: 'CREDIT', amountMinor: 50n },
        { code: 'cash_overpayment_suspense', ownerId: null, side: 'CREDIT', amountMinor: 10000n },
      ],
    },
    {
      name: 'Nothing collected: the whole amount is in suspense',
      input: { ...worked, collectedMinor: 0n },
      currencyExponent: 2,
      lines: [
        { code: 'expense_platform_discount', ownerId: null, side: 'DEBIT', amountMinor: 15000n },
        { code: 'cash_collection_suspense', ownerId: null, side: 'DEBIT', amountMinor: 310000n },
        { code: 'merchant_payable', ownerId: M, side: 'CREDIT', amountMinor: 208207n },
        { code: 'revenue_commission', ownerId: null, side: 'CREDIT', amountMinor: 36743n },
        { code: 'revenue_delivery_fee', ownerId: null, side: 'CREDIT', amountMinor: 80000n },
        { code: 'cash_rounding_result', ownerId: null, side: 'CREDIT', amountMinor: 50n },
      ],
    },
  ],
});

/** What the platform knows about a delivered cash order whose courier is the merchant's own (N6). */
const merchantCourierDeliveredSchema = z.strictObject({
  /** The actual mode: PLATFORM_ONLY never reaches this rule. */
  deliveryMode: z.enum(['STORE_ONLY', 'STORE_FIRST_THEN_PLATFORM']),
  merchantId: id,
  commissionBaseMinor: minor,
  commissionMinor: minor,
  platformDiscountMinor: minor,
  /** F belongs to the merchant (its courier) and is not a platform revenue. */
  deliveryFeeMinor: minor,
  serviceFeeMinor: minor,
  taxMinor: minor,
  exactPayableMinor: minor,
  cashRoundingMinor: minor,
  payableMinor: minor,
});
export type MerchantCourierDeliveredInput = z.infer<typeof merchantCourierDeliveredSchema>;

/**
 * N6 (settlement-lifecycle §3.1, §3.2): cash delivered by the merchant's own courier. The merchant
 * keeps the cash (D-012: the platform never records that custody), so the platform is owed the
 * commission and the rounding result, and owes the merchant the platform-funded discount:
 *   Dr merchant_receivable C + ρ; Dr expense_platform_discount Dp;
 *   Cr revenue_commission C; Cr merchant_payable Dp;
 *   rounding ρ: Cr cash_rounding_result when ρ > 0, Dr when ρ < 0.
 * C + ρ is the receivable. When it is negative (no commission and a rounding loss) the rule posts
 * Cr merchant_payable |C + ρ| instead of a negative receivable (§3.2), merged with the discount
 * credit. Fails closed like the platform-courier rule.
 */
function merchantCourierDeliveredLines(i: MerchantCourierDeliveredInput): RuleLine[] {
  if (i.serviceFeeMinor !== 0n || i.taxMinor !== 0n) {
    throw postingRefused('service fees and taxes have no approved accounts');
  }
  const nonNegative = [
    i.commissionBaseMinor,
    i.commissionMinor,
    i.platformDiscountMinor,
    i.deliveryFeeMinor,
    i.exactPayableMinor,
    i.payableMinor,
  ];
  if (nonNegative.some((v) => v < 0n)) throw postingRefused('negative amount in the snapshot');
  if (i.commissionMinor > i.commissionBaseMinor) {
    throw postingRefused('commission exceeds its base');
  }
  if (
    i.exactPayableMinor !== i.commissionBaseMinor - i.platformDiscountMinor + i.deliveryFeeMinor ||
    i.payableMinor !== i.exactPayableMinor + i.cashRoundingMinor
  ) {
    throw postingRefused('the order totals do not add up');
  }
  const rho = i.cashRoundingMinor;
  const owed = i.commissionMinor + rho; // C + ρ
  return [
    ...line('merchant_receivable', i.merchantId, 'DEBIT', owed > 0n ? owed : 0n),
    ...line('expense_platform_discount', null, 'DEBIT', i.platformDiscountMinor),
    ...line('cash_rounding_result', null, 'DEBIT', rho < 0n ? -rho : 0n),
    ...line('revenue_commission', null, 'CREDIT', i.commissionMinor),
    ...line(
      'merchant_payable',
      i.merchantId,
      'CREDIT',
      i.platformDiscountMinor + (owed < 0n ? -owed : 0n),
    ),
    ...line('cash_rounding_result', null, 'CREDIT', rho > 0n ? rho : 0n),
  ];
}

const merchantWorked: MerchantCourierDeliveredInput = {
  deliveryMode: 'STORE_ONLY',
  merchantId: M,
  commissionBaseMinor: 244950n,
  commissionMinor: 36743n,
  platformDiscountMinor: 15000n,
  deliveryFeeMinor: 80000n,
  serviceFeeMinor: 0n,
  taxMinor: 0n,
  exactPayableMinor: 309950n,
  cashRoundingMinor: 50n,
  payableMinor: 310000n,
};

/** Shares kind and source with the platform-courier rule: one collection per payment (§2.1). */
export const CASH_DELIVERED_MERCHANT_COURIER = defineRule({
  key: 'cash.delivery_collected.merchant_courier',
  version: 1,
  kind: 'cash.delivery_collected',
  sourceType: 'payment',
  accounts: [
    'merchant_receivable',
    'expense_platform_discount',
    'cash_rounding_result',
    'revenue_commission',
    'merchant_payable',
  ],
  review: { status: 'DEVELOPMENT' },
  productionGate: 'ALWAYS_POSTS',
  input: merchantCourierDeliveredSchema,
  build: merchantCourierDeliveredLines,
  examples: [
    {
      name: 'N6: worked example, merchant courier: 51793 = 51793',
      input: merchantWorked,
      currencyExponent: 2,
      lines: [
        { code: 'merchant_receivable', ownerId: M, side: 'DEBIT', amountMinor: 36793n },
        { code: 'expense_platform_discount', ownerId: null, side: 'DEBIT', amountMinor: 15000n },
        { code: 'revenue_commission', ownerId: null, side: 'CREDIT', amountMinor: 36743n },
        { code: 'merchant_payable', ownerId: M, side: 'CREDIT', amountMinor: 15000n },
        { code: 'cash_rounding_result', ownerId: null, side: 'CREDIT', amountMinor: 50n },
      ],
    },
    {
      name: "N6': rounding loss of 40 (F 79990): 51743 = 51743",
      input: {
        ...merchantWorked,
        deliveryFeeMinor: 79990n,
        exactPayableMinor: 309940n,
        cashRoundingMinor: -40n,
        payableMinor: 309900n,
      },
      currencyExponent: 2,
      lines: [
        { code: 'merchant_receivable', ownerId: M, side: 'DEBIT', amountMinor: 36703n },
        { code: 'expense_platform_discount', ownerId: null, side: 'DEBIT', amountMinor: 15000n },
        { code: 'cash_rounding_result', ownerId: null, side: 'DEBIT', amountMinor: 40n },
        { code: 'revenue_commission', ownerId: null, side: 'CREDIT', amountMinor: 36743n },
        { code: 'merchant_payable', ownerId: M, side: 'CREDIT', amountMinor: 15000n },
      ],
    },
    {
      name: 'C + rho < 0: no commission and a rounding loss of 40 credits the merchant, not a negative receivable',
      input: {
        ...merchantWorked,
        commissionMinor: 0n,
        platformDiscountMinor: 0n,
        exactPayableMinor: 324950n,
        cashRoundingMinor: -40n,
        payableMinor: 324910n,
      },
      currencyExponent: 2,
      lines: [
        { code: 'cash_rounding_result', ownerId: null, side: 'DEBIT', amountMinor: 40n },
        { code: 'merchant_payable', ownerId: M, side: 'CREDIT', amountMinor: 40n },
      ],
    },
  ],
});

/** Courier pay earned at delivery (§4.1): Dr expense_courier_cost / Cr courier_payable. */
export const COURIER_PAYOUT_ACCRUED = defineRule({
  key: 'courier.payout_accrued',
  version: 1,
  kind: 'courier.payout_accrued',
  sourceType: 'delivery_assignment',
  accounts: ['expense_courier_cost', 'courier_payable'],
  review: { status: 'DEVELOPMENT' },
  productionGate: 'ALWAYS_POSTS',
  input: z.strictObject({ courierId: id, payoutMinor: minor }),
  build: ({ courierId, payoutMinor }) => {
    if (payoutMinor < 0n) throw postingRefused('negative courier pay');
    return [
      ...line('expense_courier_cost', null, 'DEBIT', payoutMinor),
      ...line('courier_payable', courierId, 'CREDIT', payoutMinor),
    ];
  },
  examples: [
    {
      name: 'Courier pay 60000',
      input: { courierId: K, payoutMinor: 60000n },
      currencyExponent: 2,
      lines: [
        { code: 'expense_courier_cost', ownerId: null, side: 'DEBIT', amountMinor: 60000n },
        { code: 'courier_payable', ownerId: K, side: 'CREDIT', amountMinor: 60000n },
      ],
    },
  ],
});

/** Cash handed in by a courier (§4.1): Dr platform_cash / Cr courier_cash_in_hand. */
export const CASH_HANDOVER_RECEIVED = defineRule({
  key: 'cash.handover_received',
  version: 1,
  kind: 'cash.handover_received',
  sourceType: 'courier_cash_handover',
  accounts: ['platform_cash', 'courier_cash_in_hand'],
  review: { status: 'DEVELOPMENT' },
  productionGate: 'ALWAYS_POSTS',
  input: z.strictObject({ courierId: id, amountMinor: minor }),
  build: ({ courierId, amountMinor }) => [
    ...line('platform_cash', null, 'DEBIT', amountMinor),
    ...line('courier_cash_in_hand', courierId, 'CREDIT', amountMinor),
  ],
  examples: [
    {
      name: 'Handover of 310000',
      input: { courierId: K, amountMinor: 310000n },
      currencyExponent: 2,
      lines: [
        { code: 'platform_cash', ownerId: null, side: 'DEBIT', amountMinor: 310000n },
        { code: 'courier_cash_in_hand', ownerId: K, side: 'CREDIT', amountMinor: 310000n },
      ],
    },
  ],
});

/**
 * Remittance shortage declared when Finance closes a courier's cash (§4.5): the missing cash leaves
 * the courier's hand into suspense until reviewed. Never courier debt here (D-012).
 */
export const CASH_REMITTANCE_SHORTAGE = defineRule({
  key: 'cash.remittance_shortage',
  version: 1,
  kind: 'cash.remittance_shortage',
  sourceType: 'cash_discrepancy',
  accounts: ['cash_remittance_suspense', 'courier_cash_in_hand'],
  review: { status: 'DEVELOPMENT' },
  productionGate: 'ALWAYS_POSTS',
  input: z.strictObject({ courierId: id, shortageMinor: minor }),
  build: ({ courierId, shortageMinor }) => [
    ...line('cash_remittance_suspense', null, 'DEBIT', shortageMinor),
    ...line('courier_cash_in_hand', courierId, 'CREDIT', shortageMinor),
  ],
  examples: [
    {
      name: 'Close with a shortage of 5000',
      input: { courierId: K, shortageMinor: 5000n },
      currencyExponent: 2,
      lines: [
        { code: 'cash_remittance_suspense', ownerId: null, side: 'DEBIT', amountMinor: 5000n },
        { code: 'courier_cash_in_hand', ownerId: K, side: 'CREDIT', amountMinor: 5000n },
      ],
    },
  ],
});

/**
 * An approved resolution moves the shortage out of its suspense account (§4.5): to the courier
 * (an approved finding) or to an approved write-off. Development rules (no accountant review).
 */
export const CASH_DISCREPANCY_RESOLVED = defineRule({
  key: 'cash.discrepancy_resolved',
  version: 1,
  kind: 'cash.discrepancy_resolved',
  sourceType: 'cash_discrepancy',
  accounts: [
    'courier_receivable',
    'expense_cash_loss',
    'cash_collection_suspense',
    'cash_remittance_suspense',
  ],
  review: { status: 'DEVELOPMENT' },
  productionGate: 'NEEDS_APPROVAL',
  input: z.strictObject({
    source: z.enum(['COLLECTION', 'REMITTANCE']),
    resolution: z.enum(['COURIER_RESPONSIBLE', 'WRITE_OFF']),
    courierId: id,
    shortageMinor: minor,
  }),
  build: ({ source, resolution, courierId, shortageMinor }) => {
    if (shortageMinor <= 0n) throw postingRefused('only a shortage can be resolved this way');
    const suspense =
      source === 'COLLECTION' ? 'cash_collection_suspense' : 'cash_remittance_suspense';
    return [
      ...(resolution === 'COURIER_RESPONSIBLE'
        ? line('courier_receivable', courierId, 'DEBIT', shortageMinor)
        : line('expense_cash_loss', null, 'DEBIT', shortageMinor)),
      ...line(suspense, null, 'CREDIT', shortageMinor),
    ];
  },
  examples: [
    {
      name: 'Remittance shortage, courier responsible',
      input: {
        source: 'REMITTANCE',
        resolution: 'COURIER_RESPONSIBLE',
        courierId: K,
        shortageMinor: 5000n,
      },
      currencyExponent: 2,
      lines: [
        { code: 'courier_receivable', ownerId: K, side: 'DEBIT', amountMinor: 5000n },
        { code: 'cash_remittance_suspense', ownerId: null, side: 'CREDIT', amountMinor: 5000n },
      ],
    },
    {
      name: 'Collection shortage, written off',
      input: { source: 'COLLECTION', resolution: 'WRITE_OFF', courierId: K, shortageMinor: 10000n },
      currencyExponent: 2,
      lines: [
        { code: 'expense_cash_loss', ownerId: null, side: 'DEBIT', amountMinor: 10000n },
        { code: 'cash_collection_suspense', ownerId: null, side: 'CREDIT', amountMinor: 10000n },
      ],
    },
  ],
});

export const CASH_RULES = [
  CASH_DELIVERED_PLATFORM_COURIER,
  CASH_DELIVERED_MERCHANT_COURIER,
  COURIER_PAYOUT_ACCRUED,
  CASH_HANDOVER_RECEIVED,
  CASH_REMITTANCE_SHORTAGE,
  CASH_DISCREPANCY_RESOLVED,
] as const;
