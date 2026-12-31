import type { CatalogueAccount } from './account-catalogue.js';

/**
 * Accounts of the office and courier cash postings (T-SETTLEMENT-008, D-173a to D-173h).
 * Development chart: no accountant has reviewed or approved it.
 */
export const OFFICE_CASH_ACCOUNTS = {
  cash_in_transit: {
    owner: 'PLATFORM',
    type: 'ASSET',
    normalSide: 'DEBIT',
    nameEn: 'Cash in transit to the bank',
    nameAr: 'نقد في الطريق إلى البنك',
    proposed: true,
  },
  office_cash_suspense: {
    owner: 'PLATFORM',
    type: 'ASSET',
    normalSide: 'DEBIT',
    nameEn: 'Office cash shortage suspense',
    nameAr: 'معلق عجز نقد المكتب',
    proposed: true,
  },
  employee_receivable: {
    owner: 'EMPLOYEE',
    type: 'ASSET',
    normalSide: 'DEBIT',
    nameEn: 'Employee receivable',
    nameAr: 'ذمم الموظف المدينة',
    proposed: true,
  },
  office_overage_held: {
    owner: 'PLATFORM',
    type: 'LIABILITY',
    normalSide: 'CREDIT',
    nameEn: 'Office cash over, held for its owner',
    nameAr: 'فائض نقد المكتب المحتفظ به لصاحبه',
    proposed: true,
  },
  courier_extra_cash_held: {
    owner: 'COURIER',
    type: 'LIABILITY',
    normalSide: 'CREDIT',
    nameEn: 'Extra courier cash, held for its owner',
    nameAr: 'مبالغ زائدة من المندوب محتفظ بها لصاحبها',
    proposed: true,
  },
  company_books_account: {
    owner: 'PLATFORM',
    type: 'EQUITY',
    normalSide: 'CREDIT',
    nameEn: 'Transfers with the company books',
    nameAr: 'التحويلات مع دفاتر الشركة',
    proposed: true,
  },
  expense_bank_charges: {
    owner: 'PLATFORM',
    type: 'EXPENSE',
    normalSide: 'DEBIT',
    nameEn: 'Bank charges',
    nameAr: 'رسوم البنك',
    proposed: true,
  },
} as const satisfies Record<string, CatalogueAccount>;
