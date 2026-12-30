import { DomainError } from '../../../common/errors/domain-error.js';

/**
 * Office and courier cash records (T-SETTLEMENT-008; D-074e, D-074h, D-173a to D-173h). Pure:
 * the record types, the policy flag of each, the production gate and the company transfer limit.
 */

export const OFFICE_CASH_TYPES = [
  'BANK_DEPOSIT',
  'OFFICE_COUNT',
  'SHORTAGE_RESOLUTION',
  'OVERAGE_RETURN',
  'DEBT_REPAYMENT',
  'SHORTAGE_PAYMENT',
  'EXTRA_CASH',
  'EXTRA_CASH_RETURN',
  'COMPANY_TRANSFER',
  'BANK_CHARGE',
  'REVERSAL',
] as const;
export type OfficeCashType = (typeof OFFICE_CASH_TYPES)[number];

export const OFFICE_CASH_STATUSES = ['PROPOSED', 'CONFIRMED', 'REJECTED'] as const;
export type OfficeCashStatus = (typeof OFFICE_CASH_STATUSES)[number];

/** The flags of the policy `accounting.office_cash`. */
export type OfficeCashFlow =
  | 'bankDeposits'
  | 'officeCounts'
  | 'debtRepayments'
  | 'shortagePayments'
  | 'extraCash'
  | 'companyTransfers'
  | 'bankCharges';

/** The flow of a record. A review or a release belongs to the flow of the record it completes. */
export function flowOf(type: OfficeCashType, parentType?: OfficeCashType): OfficeCashFlow {
  switch (type) {
    case 'BANK_DEPOSIT':
      return 'bankDeposits';
    case 'OFFICE_COUNT':
    case 'OVERAGE_RETURN':
      return 'officeCounts';
    case 'DEBT_REPAYMENT':
      return 'debtRepayments';
    case 'SHORTAGE_PAYMENT':
      return 'shortagePayments';
    case 'EXTRA_CASH':
    case 'EXTRA_CASH_RETURN':
      return 'extraCash';
    case 'COMPANY_TRANSFER':
      return 'companyTransfers';
    case 'BANK_CHARGE':
      return 'bankCharges';
    case 'SHORTAGE_RESOLUTION':
    case 'REVERSAL':
      if (!parentType) throw new Error(`${type} needs the type of its parent`);
      return flowOf(parentType);
  }
}

/** D-012 condition: no unconfirmed posting rule moves money in production. */
export function assertOfficeCashAllowed(env: {
  NODE_ENV: string;
  OFFICE_CASH_PRODUCTION_ENABLED: boolean;
}): void {
  if (env.NODE_ENV === 'production' && !env.OFFICE_CASH_PRODUCTION_ENABLED) {
    throw new DomainError(
      'RULE_VIOLATION',
      'OFFICE_CASH_NOT_APPROVED',
      'Office and courier cash records are not enabled in this environment: an accountant has not confirmed the posting rules.',
    );
  }
}

export interface TransferLimitFigures {
  /** Office cash and the bank: money that is confirmed to be there. */
  moneyMinor: bigint;
  /** Every liability balance, party by party, never netted against another party. */
  owedMinor: bigint;
  /** Revenue minus expense to date. */
  resultMinor: bigint;
  /** Money already sent to the company books (confirmed, not reversed). */
  transferredOutMinor: bigint;
  /** Recorded as receivable or held in suspense: earned or assumed, but not there. */
  notThereMinor: bigint;
}

/**
 * D-173g: how much may move to the company books. The smaller of the money that is not owed to
 * anyone and the platform's own earnings that have not been sent already, never below zero.
 * Money in transit, cash still with couriers and money at a payment provider are not counted as
 * money; money received from the company books never raises the earnings.
 */
export function transferLimit(f: TransferLimitFigures): bigint {
  const free = f.moneyMinor - f.owedMinor;
  const earned = f.resultMinor - f.transferredOutMinor - f.notThereMinor;
  const limit = free < earned ? free : earned;
  return limit > 0n ? limit : 0n;
}
