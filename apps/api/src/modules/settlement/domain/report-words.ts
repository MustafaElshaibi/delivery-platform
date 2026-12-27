import type { DocumentLanguage } from '../../../platform/documents/index.js';

type Words = Readonly<Record<DocumentLanguage, string>>;
const w = (ar: string, en: string): Words => ({ ar, en });

/** The texts of the settlement reports. */
export const SETTLEMENT_WORDS = {
  stream: w('نوع التسوية', 'Stream'),
  method: w('الطريقة', 'Method'),
  count: w('العدد', 'Count'),
  amount: w('المبلغ', 'Amount'),
  fee: w('الرسوم', 'Fees'),
  total: w('الإجمالي', 'Total'),
  settled: w('عمليات صرف مكتملة', 'Payouts settled'),
  returned: w('عمليات صرف أعادها المصرف', 'Payouts returned by the bank'),
  collections: w('تحصيلات مؤكدة', 'Collections confirmed'),
  ledgerCheck: w('المطابقة مع دفتر الأستاذ', 'Check against the ledger'),
  check: w('التحقق', 'Check'),
  records: w('سجلات الصرف', 'Payout records'),
  ledger: w('دفتر الأستاذ', 'Ledger'),
  result: w('النتيجة', 'Result'),
  matches: w('متطابق', 'Matches'),
  differs: w('مختلف', 'Differs'),
  differences: w('الفروقات', 'Differences'),
  mismatch: w(
    'فشل التحقق: سجلات الصرف ودفتر الأستاذ لا يتطابقان في هذه الفترة.',
    'Check failed: the payout records and the ledger disagree for this period.',
  ),
  nothing: w('لا شيء في هذه الفترة.', 'Nothing in this period.'),
  none: w('لا شيء.', 'None.'),
  development: w(
    'تستند هذه الأرقام إلى قواعد ترحيل تطويرية لم يراجعها محاسب ولم يعتمدها.',
    'These figures follow development posting rules that no accountant has reviewed or approved.',
  ),
  asOf: w('كما في (بالتوقيت العالمي)', 'As of (UTC)'),
  payouts: w('عمليات الصرف', 'Payouts'),
  status: w('الحالة', 'Status'),
  statements: w('الكشوف', 'Statements'),
  state: w('الوضع', 'What waits'),
  pendingApproval: w('كشوف بانتظار الاعتماد', 'Statements waiting for approval'),
  toPay: w('كشوف معتمدة لم تُصرف بالكامل', 'Approved statements still to pay'),
  toCollect: w('كشوف معتمدة لم تُحصّل بالكامل', 'Approved statements still to collect'),
  unconfirmed: w('تحصيلات بانتظار التأكيد', 'Collections waiting for confirmation'),
  cases: w('حالات صرف مفتوحة', 'Open payout cases'),
  caseKind: w('نوع الحالة', 'Kind of case'),
  escalated: w('مصعّدة', 'Escalated'),
  period: w('الفترة (بالتوقيت العالمي)', 'Period (UTC)'),
  to: w('إلى', 'to'),
  start: w('أول كشف', 'the start'),
  statement: w('رقم الكشف', 'Statement ID'),
  broughtForward: w('مرحَّل من قبل', 'Brought forward'),
  periodNet: w('صافي الفترة', 'Period net'),
  payable: w('المستحق دفعه', 'Payable'),
  receivable: w('المستحق تحصيله', 'Receivable'),
  paid: w('المدفوع', 'Paid'),
  collected: w('المحصَّل', 'Collected'),
  totals: w('الخلاصة', 'Summary'),
  item: w('البند', 'Item'),
  lines: w('البنود', 'Lines'),
  lineNo: w('الرقم', 'No.'),
  date: w('التاريخ', 'Date'),
  kind: w('نوع الحركة', 'Kind'),
  order: w('الطلب', 'Order'),
  account: w('الحساب', 'Account'),
  effect: w('الأثر على الطرف', 'Effect on the party'),
} as const;

const NAMES = {
  stream: {
    MERCHANT: w('مستحقات التجار', 'Merchant settlement'),
    COURIER_EARNINGS: w('أرباح المندوبين', 'Courier earnings'),
  },
  party: { MERCHANT: w('التاجر', 'Merchant'), COURIER: w('المندوب', 'Courier') },
  method: {
    BANK_TRANSFER: w('تحويل بنكي', 'Bank transfer'),
    CASH: w('نقدًا في مكتب', 'Cash at an office'),
    PROVIDER: w('مزوّد صرف', 'Payout provider'),
  },
  check: {
    SETTLED: w('عمليات الصرف المكتملة', 'Payouts settled'),
    FEE: w('رسوم الصرف', 'Payout fees'),
    RETURNED: w('المرتجعات المصرفية', 'Bank returns'),
    COLLECTION: w('التحصيلات', 'Collections'),
  },
  result: {
    NO_RECORD: w('في الدفتر بلا سجل صرف', 'In the ledger without a payout record'),
    NO_POSTING: w('مسجّل بلا قيده في الدفتر', 'Recorded without its ledger posting'),
    AMOUNT_DIFFERS: w('المبالغ مختلفة', 'Amounts differ'),
  },
  payout: {
    PREPARED: w('بانتظار الاعتماد', 'Waiting for approval'),
    APPROVED: w('معتمد، لم يُرسل', 'Approved, not sent'),
    PROCESSING: w('أُرسل، بانتظار النتيجة', 'Sent, waiting for the outcome'),
    UNKNOWN: w('النتيجة مجهولة', 'Outcome unknown'),
  },
  statement: {
    DRAFT: w('مسودة', 'Draft'),
    PENDING_APPROVAL: w('بانتظار الاعتماد', 'Waiting for approval'),
    APPROVED: w('معتمد', 'Approved'),
    PAYOUT_PROCESSING: w('الصرف جارٍ', 'Payout in progress'),
    PAID: w('مدفوع', 'Paid'),
    PARTIALLY_PAID: w('مدفوع جزئيًا', 'Partly paid'),
    PAYOUT_FAILED: w('فشل الصرف', 'Payout failed'),
    PAYOUT_UNKNOWN: w('نتيجة الصرف مجهولة', 'Payout outcome unknown'),
    CARRIED_FORWARD: w('مرحَّل', 'Carried forward'),
    VOIDED: w('مُبطَل', 'Voided'),
  },
  case: {
    UNKNOWN_OUTCOME: w('نتيجة مجهولة', 'Unknown outcome'),
    PROCESSING_STALE: w('أُرسل منذ مدة ولم تظهر نتيجته', 'Sent a while ago, no outcome yet'),
    NOT_FOUND_PROPOSED: w('اقتراح «غير موجود»', 'Proposed as not found'),
    RETURN_REPORTED: w('بلاغ بإرجاع مصرفي', 'Bank return reported'),
    NOT_FOUND: w('غير موجود لدى المزوّد', 'Not found at the provider'),
    AMOUNT_MISMATCH: w('اختلاف في المبلغ', 'Amounts differ'),
    CONTRADICTORY_EVIDENCE: w('أدلة متعارضة', 'Contradictory evidence'),
  },
} as const satisfies Record<string, Record<string, Words>>;

/** A stored value in the reader's words; one without words is shown as it is stored. */
export function settlementName(
  group: keyof typeof NAMES,
  value: string,
  language: DocumentLanguage,
): string {
  return (NAMES[group] as Record<string, Words>)[value]?.[language] ?? value;
}
