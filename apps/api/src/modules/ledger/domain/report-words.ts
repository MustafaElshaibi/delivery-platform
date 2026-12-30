import type { DocumentLanguage } from '../../../platform/documents/index.js';

type Words = Readonly<Record<DocumentLanguage, string>>;
const w = (ar: string, en: string): Words => ({ ar, en });

/** What each kind of ledger transaction is called in a report. */
export const KIND_WORDS: Readonly<Record<string, Words>> = {
  'cash.delivery_collected': w('نقد محصّل عند التسليم', 'Cash collected on delivery'),
  'cash.handover_received': w('استلام نقد من المندوب', 'Cash handover'),
  'cash.remittance_shortage': w('عجز في التوريد', 'Remittance shortage'),
  'cash.discrepancy_resolved': w('معالجة فرق', 'Discrepancy resolved'),
  'online.captured': w('دفعة إلكترونية محصّلة', 'Online payment captured'),
  'online.order_completed': w('إتمام طلب مدفوع إلكترونيًا', 'Online order completed'),
  'online.provider_fee': w('رسوم مزود الدفع', 'Payment provider fee'),
  'online.unapplied_capture': w('تحصيل غير مطبّق', 'Unapplied capture'),
  'online.unapplied_receipt': w('مقبوض غير مطبّق', 'Unapplied receipt'),
  'provider.payout_settled': w('تسوية مزود الدفع', 'Payment provider settlement'),
  'refund.liability': w('استرداد مستحق', 'Refund owed'),
  'refund.disbursed': w('استرداد مدفوع', 'Refund paid'),
  'courier.payout_accrued': w('أجر مندوب مستحق', 'Courier pay earned'),
  'courier.addition_accrued': w('أجر إضافي للمندوب', 'Courier extra pay'),
  'compensation.accrued': w('تعويض', 'Compensation'),
  'settlement.normalised': w('مقاصة الكشف', 'Statement offset'),
  'settlement.collection_received': w('تحصيل مستلم', 'Collection received'),
  'payout.settled': w('صرف مكتمل', 'Payout settled'),
  'payout.fee': w('رسوم صرف', 'Payout fee'),
  'ledger.reversal': w('عكس قيد', 'Reversal'),
  'adjustment.commission_undercharged': w('عمولة محتسبة بأقل من اللازم', 'Commission undercharged'),
  'adjustment.commission_overcharged': w('عمولة محتسبة بأكثر من اللازم', 'Commission overcharged'),
  'adjustment.merchant_goodwill_credit': w('رصيد حسن نية للتاجر', 'Merchant goodwill credit'),
  'adjustment.courier_goodwill_credit': w('رصيد حسن نية للمندوب', 'Courier goodwill credit'),
  'adjustment.courier_pay_reduction': w('تخفيض أجر المندوب', 'Courier pay reduction'),
  'adjustment.courier_receivable_recovery': w(
    'استرداد دين مندوب من أرباحه',
    'Courier debt recovered from earnings',
  ),
  'office.deposit_sent': w('إيداع نقدي في الطريق إلى البنك', 'Cash sent to the bank'),
  'office.deposit_confirmed': w('تأكيد الإيداع البنكي', 'Bank deposit confirmed'),
  'office.count_short': w('عجز في جرد المكتب', 'Office count short'),
  'office.count_over': w('فائض في جرد المكتب', 'Office count over'),
  'office.shortage_loss': w('عجز المكتب خسارة', 'Office shortage written off'),
  'office.shortage_employee_debt': w(
    'عجز المكتب دين على موظف',
    'Office shortage charged to an employee',
  ),
  'office.overage_returned': w('إعادة فائض المكتب لصاحبه', 'Office overage returned to its owner'),
  'office.debt_repaid': w('سداد المندوب دينه نقدًا', 'Courier debt repaid in cash'),
  'office.shortage_brought': w('إحضار المندوب النقد الناقص', 'Missing cash brought by the courier'),
  'office.extra_cash_received': w('نقد زائد من المندوب', 'Extra cash from a courier'),
  'office.extra_cash_released': w('تسليم النقد الزائد لصاحبه', 'Extra cash paid to its owner'),
  'office.company_transfer_out': w('تحويل إلى دفاتر الشركة', 'Transfer to the company books'),
  'office.company_transfer_in': w('تحويل من دفاتر الشركة', 'Transfer from the company books'),
  'office.bank_charge': w('رسوم بنكية', 'Bank charge'),
};

/** A kind without words (an old or a new one) is shown as it is stored. */
export const ledgerKindName = (kind: string, language: DocumentLanguage): string =>
  KIND_WORDS[kind]?.[language] ?? kind;

export const OWNER_WORDS: Readonly<Record<string, Words>> = {
  PLATFORM: w('المنصة', 'Platform'),
  MERCHANT: w('تاجر', 'Merchant'),
  COURIER: w('مندوب', 'Courier'),
  CUSTOMER: w('عميل', 'Customer'),
  EMPLOYEE: w('موظف', 'Employee'),
};

export const ACCOUNT_TYPE_WORDS: Readonly<Record<string, Words>> = {
  ASSET: w('أصول', 'Assets'),
  LIABILITY: w('التزامات', 'Liabilities'),
  EQUITY: w('حقوق الملكية', 'Equity'),
  REVENUE: w('إيرادات', 'Revenue'),
  EXPENSE: w('مصروفات', 'Expenses'),
};

/** The texts of the ledger reports. */
export const LEDGER_WORDS = {
  account: w('الحساب', 'Account'),
  party: w('الطرف', 'Party'),
  ownerType: w('نوع الطرف', 'Party type'),
  type: w('النوع', 'Type'),
  date: w('التاريخ', 'Date'),
  kind: w('نوع الحركة', 'Kind'),
  opening: w('الرصيد الافتتاحي', 'Opening balance'),
  debit: w('مدين', 'Debit'),
  credit: w('دائن', 'Credit'),
  balance: w('الرصيد', 'Balance'),
  closing: w('الرصيد الختامي', 'Closing balance'),
  net: w('الصافي', 'Net'),
  opposite: w('أرصدة في الجانب المعاكس', 'Balances on the other side'),
  total: w('الإجمالي', 'Total'),
  periodTotal: w('مجموع الفترة والرصيد الختامي', 'Period total and closing balance'),
  position: w('صافي المركز', 'Net position'),
  owesPlatform: w('مدين للمنصة', 'Owes the platform'),
  owedByPlatform: w('دائن على المنصة', 'The platform owes'),
  accounts: w('الحسابات', 'Accounts'),
  entries: w('القيود', 'Entries'),
  reversal: w('عكس قيد', 'reversal'),
  unclassified: w('حساب خارج دليل الحسابات', 'Not in the chart of accounts'),
  totalRevenue: w('إجمالي الإيرادات', 'Total revenue'),
  totalExpense: w('إجمالي المصروفات', 'Total expense'),
  operatingResult: w('النتيجة التشغيلية', 'Operating result'),
  otherAccounts: w(
    'حركة جميع الحسابات الأخرى (صافي المدين)',
    'Movement of all other accounts (net debit)',
  ),
  totalAssets: w('إجمالي الأصول', 'Total assets'),
  totalLiabilities: w('إجمالي الالتزامات', 'Total liabilities'),
  totalEquity: w('إجمالي حقوق الملكية', 'Total equity'),
  cumulativeResult: w('النتيجة المتراكمة', 'Result to date'),
  nothing: w('لم يُرحّل شيء يطابق هذا التقرير.', 'Nothing was posted for this report.'),
  development: w(
    'تستند هذه الأرقام إلى قواعد ترحيل تطويرية لم يراجعها محاسب ولم يعتمدها.',
    'These figures follow development posting rules that no accountant has reviewed or approved.',
  ),
  notBalanced: w(
    'هذا التقرير غير متوازن: لا تعتمد على أرقامه قبل مراجعته.',
    'This report does not balance: do not rely on its figures before it is checked.',
  ),
} as const;
