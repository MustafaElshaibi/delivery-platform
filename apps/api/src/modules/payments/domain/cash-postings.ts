import { DomainError } from '../../../common/errors/domain-error.js';
import { ACCOUNT_CATALOGUE } from '../../ledger/account-catalogue.public.js';

/**
 * Cash custody postings (T-PAY-CASH-003; D-012, D-013; docs/payments-and-settlements.md §3–§4).
 * Development posting rules: approved for implementation and tests, NOT reviewed by an accountant
 * and not for real money until that review (D-013 condition). Pure: amounts in, lines out.
 */

export type OwnerType = 'PLATFORM' | 'MERCHANT' | 'COURIER';
export type Side = 'DEBIT' | 'CREDIT';

/** The development chart of accounts used so far (payments-and-settlements.md §3). */
export const CASH_ACCOUNTS = {
  courier_cash_in_hand: { owner: 'COURIER', normalSide: 'DEBIT' },
  platform_cash: { owner: 'PLATFORM', normalSide: 'DEBIT' },
  merchant_payable: { owner: 'MERCHANT', normalSide: 'CREDIT' },
  courier_payable: { owner: 'COURIER', normalSide: 'CREDIT' },
  revenue_commission: { owner: 'PLATFORM', normalSide: 'CREDIT' },
  revenue_delivery_fee: { owner: 'PLATFORM', normalSide: 'CREDIT' },
  cash_rounding_result: { owner: 'PLATFORM', normalSide: 'CREDIT' },
  expense_platform_discount: { owner: 'PLATFORM', normalSide: 'DEBIT' },
  expense_courier_cost: { owner: 'PLATFORM', normalSide: 'DEBIT' },
  cash_collection_suspense: { owner: 'PLATFORM', normalSide: 'DEBIT' },
  cash_overpayment_suspense: { owner: 'PLATFORM', normalSide: 'CREDIT' },
  cash_remittance_suspense: { owner: 'PLATFORM', normalSide: 'DEBIT' },
  courier_receivable: { owner: 'COURIER', normalSide: 'DEBIT' },
  expense_cash_loss: { owner: 'PLATFORM', normalSide: 'DEBIT' },
} as const satisfies Record<string, { owner: OwnerType; normalSide: Side }>;

// Existing cash postings retain their stable codes and sides; the ledger catalogue is authoritative.
for (const [code, account] of Object.entries(CASH_ACCOUNTS)) {
  const definition = ACCOUNT_CATALOGUE[code as keyof typeof ACCOUNT_CATALOGUE];
  if (definition.owner !== account.owner || definition.normalSide !== account.normalSide) {
    throw new Error(`Cash account ${code} differs from ledger catalogue`);
  }
}

export type CashAccountCode = keyof typeof CASH_ACCOUNTS;

/** One line: which account (by code and owner) and how much on which side. Always > 0. */
export interface CashLine {
  code: CashAccountCode;
  /** The merchant or courier the account belongs to; null for platform accounts. */
  ownerId: string | null;
  side: Side;
  amountMinor: bigint;
}

/** The order's financial snapshot and what the courier actually kept (§4.1, §4.5). */
export interface CashDeliveredInput {
  deliveryMode: 'PLATFORM_ONLY' | 'STORE_ONLY' | 'STORE_FIRST_THEN_PLATFORM';
  merchantId: string;
  courierId: string;
  /** B: products and options after merchant-funded discounts. */
  commissionBaseMinor: bigint;
  /** C: commission on B. */
  commissionMinor: bigint;
  /** Dp: platform-funded discounts. */
  platformDiscountMinor: bigint;
  /** F: customer delivery fee (the platform's with a platform courier). */
  deliveryFeeMinor: bigint;
  serviceFeeMinor: bigint;
  taxMinor: bigint;
  /** E: exact payable. */
  exactPayableMinor: bigint;
  /** ρ = R − E, signed: positive is a platform gain, negative a loss. */
  cashRoundingMinor: bigint;
  /** R: the rounded cash due. */
  payableMinor: bigint;
  /** K: cash the courier kept (after change). */
  collectedMinor: bigint;
}

export const postingRefused = (issue: string) =>
  new DomainError(
    'RULE_VIOLATION',
    'CASH_POSTING_UNSUPPORTED',
    'This delivery cannot be recorded in the books yet.',
    [{ issue }],
  );

const line = (
  code: CashAccountCode,
  ownerId: string | null,
  side: Side,
  amountMinor: bigint,
): CashLine[] => (amountMinor > 0n ? [{ code, ownerId, side, amountMinor }] : []);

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
export function cashDeliveredLines(i: CashDeliveredInput): CashLine[] {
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

/** Courier pay earned at delivery (§4.1): Dr expense_courier_cost / Cr courier_payable. */
export function payoutAccruedLines(courierId: string, payoutMinor: bigint): CashLine[] {
  if (payoutMinor < 0n) throw postingRefused('negative courier pay');
  return [
    ...line('expense_courier_cost', null, 'DEBIT', payoutMinor),
    ...line('courier_payable', courierId, 'CREDIT', payoutMinor),
  ];
}

/** Cash handed in by a courier (§4.1): Dr platform_cash / Cr courier_cash_in_hand. */
export function handoverLines(courierId: string, amountMinor: bigint): CashLine[] {
  return [
    ...line('platform_cash', null, 'DEBIT', amountMinor),
    ...line('courier_cash_in_hand', courierId, 'CREDIT', amountMinor),
  ];
}

/**
 * Remittance shortage declared when Finance closes a courier's cash (§4.5): the missing cash leaves
 * the courier's hand into suspense until reviewed. Never courier debt here (D-012).
 */
export function remittanceShortageLines(courierId: string, shortageMinor: bigint): CashLine[] {
  return [
    ...line('cash_remittance_suspense', null, 'DEBIT', shortageMinor),
    ...line('courier_cash_in_hand', courierId, 'CREDIT', shortageMinor),
  ];
}

export type ShortageSource = 'COLLECTION' | 'REMITTANCE';
export type ShortageResolution = 'COURIER_RESPONSIBLE' | 'WRITE_OFF';

/**
 * An approved resolution moves the shortage out of its suspense account (§4.5): to the courier
 * (an approved finding) or to an approved write-off. Development rules (no accountant review).
 */
export function shortageResolutionLines(
  source: ShortageSource,
  resolution: ShortageResolution,
  courierId: string,
  shortageMinor: bigint,
): CashLine[] {
  if (shortageMinor <= 0n) throw postingRefused('only a shortage can be resolved this way');
  const suspense =
    source === 'COLLECTION' ? 'cash_collection_suspense' : 'cash_remittance_suspense';
  return [
    ...(resolution === 'COURIER_RESPONSIBLE'
      ? line('courier_receivable', courierId, 'DEBIT', shortageMinor)
      : line('expense_cash_loss', null, 'DEBIT', shortageMinor)),
    ...line(suspense, null, 'CREDIT', shortageMinor),
  ];
}
