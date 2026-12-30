import { OFFICE_CASH_ACCOUNTS } from './office-cash-accounts.js';
import type { LedgerOwnerType, LedgerSide } from './posting-rules.js';

export type AccountType = 'ASSET' | 'LIABILITY' | 'REVENUE' | 'EXPENSE' | 'EQUITY';
export interface CatalogueAccount {
  owner: LedgerOwnerType;
  type: AccountType;
  normalSide: LedgerSide;
  nameEn: string;
  nameAr: string;
  /** Not yet reviewed by the accountant (docs/payment-lifecycle.md §8 question 4). */
  proposed?: true;
}

/** D-012 development chart. Codes already used by cash postings are permanent. */
export const ACCOUNT_CATALOGUE = {
  platform_cash: {
    owner: 'PLATFORM',
    type: 'ASSET',
    normalSide: 'DEBIT',
    nameEn: 'Platform cash',
    nameAr: 'نقد المنصة',
  },
  bank_clearing: {
    owner: 'PLATFORM',
    type: 'ASSET',
    normalSide: 'DEBIT',
    nameEn: 'Bank clearing',
    nameAr: 'تسوية البنك',
  },
  courier_cash_in_hand: {
    owner: 'COURIER',
    type: 'ASSET',
    normalSide: 'DEBIT',
    nameEn: 'Courier cash in hand',
    nameAr: 'نقد لدى المندوب',
  },
  payment_provider_clearing: {
    owner: 'PLATFORM',
    type: 'ASSET',
    normalSide: 'DEBIT',
    nameEn: 'Provider clearing',
    nameAr: 'تسوية مزود الدفع',
  },
  merchant_receivable: {
    owner: 'MERCHANT',
    type: 'ASSET',
    normalSide: 'DEBIT',
    nameEn: 'Merchant receivable',
    nameAr: 'ذمم التاجر المدينة',
  },
  courier_receivable: {
    owner: 'COURIER',
    type: 'ASSET',
    normalSide: 'DEBIT',
    nameEn: 'Courier receivable',
    nameAr: 'ذمم المندوب المدينة',
  },
  cash_collection_suspense: {
    owner: 'PLATFORM',
    type: 'ASSET',
    normalSide: 'DEBIT',
    nameEn: 'Collection suspense',
    nameAr: 'معلق تحصيل النقد',
  },
  cash_remittance_suspense: {
    owner: 'PLATFORM',
    type: 'ASSET',
    normalSide: 'DEBIT',
    nameEn: 'Remittance suspense',
    nameAr: 'معلق توريد النقد',
  },
  merchant_payable: {
    owner: 'MERCHANT',
    type: 'LIABILITY',
    normalSide: 'CREDIT',
    nameEn: 'Merchant payable',
    nameAr: 'ذمم التاجر الدائنة',
  },
  courier_payable: {
    owner: 'COURIER',
    type: 'LIABILITY',
    normalSide: 'CREDIT',
    nameEn: 'Courier payable',
    nameAr: 'ذمم المندوب الدائنة',
  },
  refunds_payable: {
    owner: 'CUSTOMER',
    type: 'LIABILITY',
    normalSide: 'CREDIT',
    nameEn: 'Refunds payable',
    nameAr: 'مبالغ الاسترداد المستحقة',
  },
  customer_prepayments: {
    owner: 'PLATFORM',
    type: 'LIABILITY',
    normalSide: 'CREDIT',
    nameEn: 'Customer prepayments',
    nameAr: 'دفعات العملاء المقدمة',
  },
  unapplied_provider_receipts: {
    owner: 'PLATFORM',
    type: 'LIABILITY',
    normalSide: 'CREDIT',
    nameEn: 'Unapplied provider receipts',
    nameAr: 'مقبوضات المزود غير المطبقة',
    proposed: true,
  },
  cash_overpayment_suspense: {
    owner: 'PLATFORM',
    type: 'LIABILITY',
    normalSide: 'CREDIT',
    nameEn: 'Overpayment suspense',
    nameAr: 'معلق المبالغ الزائدة',
  },
  revenue_commission: {
    owner: 'PLATFORM',
    type: 'REVENUE',
    normalSide: 'CREDIT',
    nameEn: 'Commission revenue',
    nameAr: 'إيراد العمولة',
  },
  revenue_delivery_fee: {
    owner: 'PLATFORM',
    type: 'REVENUE',
    normalSide: 'CREDIT',
    nameEn: 'Delivery fee revenue',
    nameAr: 'إيراد التوصيل',
  },
  cash_rounding_result: {
    owner: 'PLATFORM',
    type: 'REVENUE',
    normalSide: 'CREDIT',
    nameEn: 'Cash rounding result',
    nameAr: 'نتيجة تقريب النقد',
  },
  expense_courier_cost: {
    owner: 'PLATFORM',
    type: 'EXPENSE',
    normalSide: 'DEBIT',
    nameEn: 'Courier cost',
    nameAr: 'تكلفة المندوب',
  },
  expense_platform_discount: {
    owner: 'PLATFORM',
    type: 'EXPENSE',
    normalSide: 'DEBIT',
    nameEn: 'Platform discounts',
    nameAr: 'خصومات المنصة',
  },
  expense_courier_compensation: {
    owner: 'PLATFORM',
    type: 'EXPENSE',
    normalSide: 'DEBIT',
    nameEn: 'Courier compensation',
    nameAr: 'تعويض المندوب',
  },
  expense_merchant_compensation: {
    owner: 'PLATFORM',
    type: 'EXPENSE',
    normalSide: 'DEBIT',
    nameEn: 'Merchant compensation',
    nameAr: 'تعويض التاجر',
  },
  expense_cash_loss: {
    owner: 'PLATFORM',
    type: 'EXPENSE',
    normalSide: 'DEBIT',
    nameEn: 'Cash loss',
    nameAr: 'خسارة النقد',
  },
  // D-173j: refunds the platform bears are an expense, not a discount.
  expense_customer_refunds: {
    owner: 'PLATFORM',
    type: 'EXPENSE',
    normalSide: 'DEBIT',
    nameEn: 'Customer refunds',
    nameAr: 'مبالغ مردودة للعملاء',
    proposed: true,
  },
  expense_processing_fees: {
    owner: 'PLATFORM',
    type: 'EXPENSE',
    normalSide: 'DEBIT',
    nameEn: 'Processing fees',
    nameAr: 'رسوم المعالجة',
  },
  ...OFFICE_CASH_ACCOUNTS,
} as const satisfies Record<string, CatalogueAccount>;

export type AccountCode = keyof typeof ACCOUNT_CATALOGUE;
export function catalogueAccount(code: string): CatalogueAccount | undefined {
  return ACCOUNT_CATALOGUE[code as AccountCode];
}
