import { z } from 'zod';
import { DomainError } from '../../../../common/errors/domain-error.js';
import { defineRule, line, type RuleLine } from './rule.js';

/**
 * Online collection posting rules, version 1 (docs/payment-lifecycle.md §8: P1, P2, P3/P8b; P12;
 * settlement-lifecycle §3.3: P3m). P1–P3 are the former `payments/domain/online-postings.ts`
 * builders, moved unchanged (ADR-0038, R9); their kinds and source types are the permanent ledger
 * keys already in use. DEVELOPMENT rules: not reviewed by an accountant, not for real money
 * (D-012/D-013). P4, P5, P8a, P9, P10, P11a and P11b are in `online-refund-rules.ts`; P6 posts
 * nothing; P7 is `LedgerService.reverse` of P5.
 */

export const onlinePostingRefused = (issue: string) =>
  new DomainError(
    'RULE_VIOLATION',
    'ONLINE_POSTING_UNSUPPORTED',
    'This online order cannot be recorded in the books yet.',
    [{ issue }],
  );

const id = z.string().min(1);
const minor = z.bigint();
const M = 'merchant-1';

/** P1: a PRIMARY capture. Dr payment_provider_clearing / Cr customer_prepayments. */
export const ONLINE_CAPTURED = defineRule({
  key: 'online.captured',
  version: 1,
  kind: 'online.captured',
  sourceType: 'payment_attempt',
  accounts: ['payment_provider_clearing', 'customer_prepayments'],
  review: { status: 'DEVELOPMENT' },
  productionGate: 'ALWAYS_POSTS',
  input: z.strictObject({ capturedMinor: minor }),
  build: ({ capturedMinor }): RuleLine[] => {
    if (capturedMinor <= 0n) throw onlinePostingRefused('a capture must be positive');
    return [
      ...line('payment_provider_clearing', null, 'DEBIT', capturedMinor),
      ...line('customer_prepayments', null, 'CREDIT', capturedMinor),
    ];
  },
  examples: [
    {
      name: 'P1: capture of 309950',
      input: { capturedMinor: 309950n },
      currencyExponent: 2,
      lines: [
        { code: 'payment_provider_clearing', ownerId: null, side: 'DEBIT', amountMinor: 309950n },
        { code: 'customer_prepayments', ownerId: null, side: 'CREDIT', amountMinor: 309950n },
      ],
    },
  ],
});

/** P2: the provider fee, in the attempt's currency. Dr expense_processing_fees / Cr clearing. */
export const ONLINE_PROVIDER_FEE = defineRule({
  key: 'online.provider_fee',
  version: 1,
  kind: 'online.provider_fee',
  sourceType: 'payment_attempt',
  accounts: ['expense_processing_fees', 'payment_provider_clearing'],
  review: { status: 'DEVELOPMENT' },
  productionGate: 'ALWAYS_POSTS',
  input: z.strictObject({ feeMinor: minor }),
  build: ({ feeMinor }): RuleLine[] => {
    if (feeMinor < 0n) throw onlinePostingRefused('a fee cannot be negative');
    return [
      ...line('expense_processing_fees', null, 'DEBIT', feeMinor),
      ...line('payment_provider_clearing', null, 'CREDIT', feeMinor),
    ];
  },
  examples: [
    {
      name: 'P2: provider fee 9300',
      input: { feeMinor: 9300n },
      currencyExponent: 2,
      lines: [
        { code: 'expense_processing_fees', ownerId: null, side: 'DEBIT', amountMinor: 9300n },
        { code: 'payment_provider_clearing', ownerId: null, side: 'CREDIT', amountMinor: 9300n },
      ],
    },
  ],
});

const completedSchema = z.strictObject({
  deliveryMode: z.enum(['PLATFORM_ONLY', 'STORE_ONLY', 'STORE_FIRST_THEN_PLATFORM']),
  merchantId: id,
  /** B: products and options after merchant-funded discounts. */
  commissionBaseMinor: minor,
  /** C: commission on B. */
  commissionMinor: minor,
  /** Dp: platform-funded discounts. */
  platformDiscountMinor: minor,
  /** F: delivery fee. */
  deliveryFeeMinor: minor,
  serviceFeeMinor: minor,
  taxMinor: minor,
  /** E: exact payable (online uses it unrounded). */
  exactPayableMinor: minor,
  /** The PRIMARY captured amount still held as a prepayment for this order. */
  openPrepaymentMinor: minor,
});
/** The business input of P3 and P3m; the order-side caller is typed against it. */
export type OnlineCompletedRuleInput = z.infer<typeof completedSchema>;
type Completed = OnlineCompletedRuleInput;

/** Guards shared by P3 and P3m: fail closed on anything the rules do not cover yet. */
function assertCompletable(i: Completed): void {
  if (i.serviceFeeMinor !== 0n || i.taxMinor !== 0n) {
    throw onlinePostingRefused('service fees and taxes have no approved accounts');
  }
  if (
    [
      i.commissionBaseMinor,
      i.commissionMinor,
      i.platformDiscountMinor,
      i.deliveryFeeMinor,
      i.exactPayableMinor,
    ].some((v) => v < 0n)
  ) {
    throw onlinePostingRefused('negative amount in the snapshot');
  }
  if (i.commissionMinor > i.commissionBaseMinor) {
    throw onlinePostingRefused('commission exceeds its base');
  }
  if (
    i.exactPayableMinor !==
    i.commissionBaseMinor - i.platformDiscountMinor + i.deliveryFeeMinor
  ) {
    throw onlinePostingRefused('the order totals do not add up');
  }
  if (i.openPrepaymentMinor !== i.exactPayableMinor) {
    throw onlinePostingRefused('the open prepayment differs from the effective payable');
  }
}

const worked: Completed = {
  deliveryMode: 'PLATFORM_ONLY',
  merchantId: M,
  commissionBaseMinor: 244950n,
  commissionMinor: 36743n,
  platformDiscountMinor: 15000n,
  deliveryFeeMinor: 80000n,
  serviceFeeMinor: 0n,
  taxMinor: 0n,
  exactPayableMinor: 309950n,
  openPrepaymentMinor: 309950n,
};

/**
 * P3 (and P8b, with the revision's totals): the order is delivered by a platform courier.
 * Dr customer_prepayments E; Dr expense_platform_discount Dp; Cr merchant_payable B − C;
 * Cr revenue_commission C; Cr revenue_delivery_fee F. Fails closed when the open prepayment is
 * not exactly the effective payable. Shares kind and source with P3m: one completion per payment.
 */
export const ONLINE_ORDER_COMPLETED_PLATFORM_COURIER = defineRule({
  key: 'online.order_completed.platform_courier',
  version: 1,
  kind: 'online.order_completed',
  sourceType: 'payment',
  accounts: [
    'customer_prepayments',
    'expense_platform_discount',
    'merchant_payable',
    'revenue_commission',
    'revenue_delivery_fee',
  ],
  review: { status: 'DEVELOPMENT' },
  productionGate: 'NEEDS_APPROVAL',
  input: completedSchema,
  build: (i): RuleLine[] => {
    if (i.deliveryMode !== 'PLATFORM_ONLY') {
      throw onlinePostingRefused(
        `delivery mode ${i.deliveryMode} (merchant couriers) is not built`,
      );
    }
    assertCompletable(i);
    return [
      ...line('customer_prepayments', null, 'DEBIT', i.exactPayableMinor),
      ...line('expense_platform_discount', null, 'DEBIT', i.platformDiscountMinor),
      ...line(
        'merchant_payable',
        i.merchantId,
        'CREDIT',
        i.commissionBaseMinor - i.commissionMinor,
      ),
      ...line('revenue_commission', null, 'CREDIT', i.commissionMinor),
      ...line('revenue_delivery_fee', null, 'CREDIT', i.deliveryFeeMinor),
    ];
  },
  examples: [
    {
      name: 'P3: worked example, platform courier: 324950 = 324950',
      input: worked,
      currencyExponent: 2,
      lines: [
        { code: 'customer_prepayments', ownerId: null, side: 'DEBIT', amountMinor: 309950n },
        { code: 'expense_platform_discount', ownerId: null, side: 'DEBIT', amountMinor: 15000n },
        { code: 'merchant_payable', ownerId: M, side: 'CREDIT', amountMinor: 208207n },
        { code: 'revenue_commission', ownerId: null, side: 'CREDIT', amountMinor: 36743n },
        { code: 'revenue_delivery_fee', ownerId: null, side: 'CREDIT', amountMinor: 80000n },
      ],
    },
    {
      name: 'P8b: completion after an amendment (B′ 129409, C′ 19412, Dp′ 7925, E′ 201484)',
      input: {
        ...worked,
        commissionBaseMinor: 129409n,
        commissionMinor: 19412n,
        platformDiscountMinor: 7925n,
        exactPayableMinor: 201484n,
        openPrepaymentMinor: 201484n,
      },
      currencyExponent: 2,
      lines: [
        { code: 'customer_prepayments', ownerId: null, side: 'DEBIT', amountMinor: 201484n },
        { code: 'expense_platform_discount', ownerId: null, side: 'DEBIT', amountMinor: 7925n },
        { code: 'merchant_payable', ownerId: M, side: 'CREDIT', amountMinor: 109997n },
        { code: 'revenue_commission', ownerId: null, side: 'CREDIT', amountMinor: 19412n },
        { code: 'revenue_delivery_fee', ownerId: null, side: 'CREDIT', amountMinor: 80000n },
      ],
    },
  ],
});

/**
 * P3m (settlement-lifecycle §3.3, D-056): online completion of an order the store's own courier
 * delivered. Agent model: the platform holds the online money but only the commission is its
 * income, and the delivery fee F belongs to the merchant: Dr customer_prepayments E; Dr
 * expense_platform_discount Dp; Cr merchant_payable B − C + F; Cr revenue_commission C.
 * Checkout allows such an order only where `payments.online_store_courier` is on.
 */
export const ONLINE_ORDER_COMPLETED_MERCHANT_COURIER = defineRule({
  key: 'online.order_completed.merchant_courier',
  version: 1,
  kind: 'online.order_completed',
  sourceType: 'payment',
  accounts: [
    'customer_prepayments',
    'expense_platform_discount',
    'merchant_payable',
    'revenue_commission',
  ],
  review: { status: 'DEVELOPMENT' },
  productionGate: 'NEEDS_APPROVAL',
  input: completedSchema,
  build: (i): RuleLine[] => {
    if (i.deliveryMode === 'PLATFORM_ONLY') {
      throw onlinePostingRefused('a platform-courier order is posted by the platform-courier rule');
    }
    assertCompletable(i);
    return [
      ...line('customer_prepayments', null, 'DEBIT', i.exactPayableMinor),
      ...line('expense_platform_discount', null, 'DEBIT', i.platformDiscountMinor),
      ...line(
        'merchant_payable',
        i.merchantId,
        'CREDIT',
        i.commissionBaseMinor - i.commissionMinor + i.deliveryFeeMinor,
      ),
      ...line('revenue_commission', null, 'CREDIT', i.commissionMinor),
    ];
  },
  examples: [
    {
      name: 'P3m: worked example, merchant courier: 324950 = 324950',
      input: { ...worked, deliveryMode: 'STORE_ONLY' as const },
      currencyExponent: 2,
      lines: [
        { code: 'customer_prepayments', ownerId: null, side: 'DEBIT', amountMinor: 309950n },
        { code: 'expense_platform_discount', ownerId: null, side: 'DEBIT', amountMinor: 15000n },
        { code: 'merchant_payable', ownerId: M, side: 'CREDIT', amountMinor: 288207n },
        { code: 'revenue_commission', ownerId: null, side: 'CREDIT', amountMinor: 36743n },
      ],
    },
  ],
});

/**
 * P12: the provider pays its balance out to the bank, net of fees. Dr bank_clearing / Cr
 * payment_provider_clearing. Registered so the clearing account has a defined exit; NOT WIRED
 * until a provider payout/balance feed exists (T-SETTLEMENT; D-018a), which also decides the
 * reference used as the source id. The amount is the net received (D-057): fees were booked at
 * capture. Not to be confused with
 * `payout.settled.provider`, which pays a merchant or courier.
 */
export const PROVIDER_PAYOUT_SETTLED = defineRule({
  key: 'provider.payout_settled',
  version: 1,
  kind: 'provider.payout_settled',
  sourceType: 'provider_payout',
  accounts: ['bank_clearing', 'payment_provider_clearing'],
  review: { status: 'DEVELOPMENT' },
  productionGate: 'ALWAYS_POSTS',
  input: z.strictObject({ netPayoutMinor: minor }),
  build: ({ netPayoutMinor }): RuleLine[] => {
    if (netPayoutMinor <= 0n) throw onlinePostingRefused('a provider payout must be positive');
    return [
      ...line('bank_clearing', null, 'DEBIT', netPayoutMinor),
      ...line('payment_provider_clearing', null, 'CREDIT', netPayoutMinor),
    ];
  },
  examples: [
    {
      name: 'P12: provider pays 300650 to the bank (309950 − 9300 fee)',
      input: { netPayoutMinor: 300650n },
      currencyExponent: 2,
      lines: [
        { code: 'bank_clearing', ownerId: null, side: 'DEBIT', amountMinor: 300650n },
        { code: 'payment_provider_clearing', ownerId: null, side: 'CREDIT', amountMinor: 300650n },
      ],
    },
  ],
});

export const ONLINE_RULES = [
  ONLINE_CAPTURED,
  ONLINE_PROVIDER_FEE,
  ONLINE_ORDER_COMPLETED_PLATFORM_COURIER,
  ONLINE_ORDER_COMPLETED_MERCHANT_COURIER,
  PROVIDER_PAYOUT_SETTLED,
] as const;
