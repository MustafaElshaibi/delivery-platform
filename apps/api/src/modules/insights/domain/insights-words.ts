import type { DocumentLanguage } from '../../../platform/documents/index.js';

type Words = Readonly<Record<DocumentLanguage, string>>;
const w = (ar: string, en: string): Words => ({ ar, en });

/** The texts of the insights report. The staff console says the same in `insights.*.ts`. */
export const INSIGHTS_WORDS = {
  city: w('المدينة', 'City'),
  store: w('المتجر', 'Store'),
  clock: w('الأيام بتوقيت', 'Days on the clock of'),
  period: w('الفترة', 'Period'),
  before: w('الفترة السابقة', 'The period before'),
  note: w(
    'يُحسب الطلب في يوم وصوله، ويصبح من المبيعات بعد تسليمه. لا تشمل المبيعات رسوم التوصيل ولا عمولة المنصة ولا المبالغ المستردة لاحقًا.',
    'An order counts on the day it was placed, and becomes a sale once it is delivered. Delivery fees, the platform’s commission and later refunds are not included.',
  ),
  none: w('لا شيء في هذه الفترة.', 'Nothing in this period.'),
  item: w('البند', 'Item'),
  count: w('العدد', 'Count'),
  total: w('الإجمالي', 'Total'),

  salesTable: w('المبيعات', 'Sales'),
  sales: w('المبيعات', 'Sales'),
  average: w('متوسط الطلب', 'Average order'),
  ownOffers: w('خصومات عروض المتاجر', 'Discounts of the stores’ own offers'),

  ordersTable: w('ماذا حدث للطلبات', 'What became of the orders'),
  placed: w('كل الطلبات', 'All orders placed'),
  delivered: w('سُلِّمت', 'Delivered'),
  open: w('قيد التنفيذ', 'Under way'),
  rejected: w('رفضها المتجر', 'Rejected by the store'),
  unanswered: w('لم يُرد عليها في الوقت', 'Not answered in time'),
  cancelled: w('أُلغيت', 'Cancelled'),
  notDelivered: w('تعذّر تسليمها', 'Could not be delivered'),

  customersTable: w('العملاء', 'Customers'),
  customers: w('عملاء طلبوا', 'Customers who ordered'),
  newCustomers: w('جدد', 'New'),
  returning: w('عائدون', 'Returning'),
  repeat: w('طلبوا أكثر من مرة', 'Ordered more than once'),

  closuresTable: w('لماذا انتهت طلبات دون تسليم', 'Why orders ended without delivery'),
  outcome: w('النتيجة', 'Outcome'),
  reason: w('السبب', 'Reason'),

  bestStores: w('أفضل المتاجر', 'Best stores'),
  lostStores: w('متاجر تخسر طلبات', 'Stores losing orders'),
  lost: w('طلبات ضائعة', 'Lost'),
  products: w('المنتجات الأكثر مبيعًا', 'Best-selling products'),
  product: w('المنتج', 'Product'),
  sold: w('الكمية', 'Sold'),

  timesTable: w('مدة التوصيل', 'How long delivery takes'),
  step: w('المرحلة', 'Step'),
  doorToDoor: w('من الطلب حتى التسليم', 'From order to door'),
  search: w('العثور على مندوب', 'Finding a courier'),
  storeWait: w('انتظار المندوب في المتجر', 'Courier waiting at the store'),
  ride: w('من المتجر إلى العميل', 'From store to customer'),
  measured: w('طلبات مقيسة', 'Measured'),
  median: w('الوسيط (دقيقة)', 'Typical (min)'),
  p90: w('تسعة من عشرة خلال (دقيقة)', 'Nine of ten within (min)'),
  medianBefore: w('الوسيط سابقًا (دقيقة)', 'Typical before (min)'),

  deliveriesTable: w('التوصيلات', 'Deliveries'),
  deliveries: w('كل التوصيلات', 'All deliveries'),
  failed: w('فشلت', 'Failed'),
  escalated: w('لم يُعثر على مندوب في الوقت', 'No courier found in time'),
  offers: w('عروض للمندوبين', 'Offers to couriers'),
  accepted: w('عروض مقبولة', 'Offers accepted'),

  couriers: w('المندوبون', 'Couriers'),
  courier: w('المندوب', 'Courier'),
  offered: w('عُرض عليه', 'Offered'),
  took: w('قبل', 'Accepted'),
  declined: w('رفض', 'Declined'),
  ignored: w('لم يرد', 'No answer'),
  rideTime: w('مدة التوصيل (دقيقة)', 'Ride (min)'),

  days: w('حسب اليوم', 'By day'),
  day: w('اليوم', 'Day'),
  hours: w('حسب الساعة', 'By hour'),
  hour: w('الساعة', 'Hour'),
  orders: w('الطلبات', 'Orders'),
} as const;

export const STATUS_WORDS: Readonly<Record<string, keyof typeof INSIGHTS_WORDS>> = {
  REJECTED: 'rejected',
  EXPIRED: 'unanswered',
  CANCELLED: 'cancelled',
  FULFILLMENT_FAILED: 'notDelivered',
};

/** Every code an order that was placed can be closed with. */
const REASONS: Readonly<Record<string, Words>> = {
  OUT_OF_STOCK: w('أصناف غير متوفرة', 'Out of stock'),
  TOO_BUSY: w('المتجر مشغول', 'Store too busy'),
  CLOSING: w('المتجر يغلق', 'Store closing'),
  CANNOT_PREPARE: w('لا يمكن تحضير الطلب', 'Cannot prepare the order'),
  ACCEPTANCE_TIMEOUT: w('لم يرد المتجر', 'The store did not answer'),
  CUSTOMER_REQUEST: w('ألغاه العميل', 'Cancelled by the customer'),
  CUSTOMER_ASKED_SUPPORT: w('طلب العميل من الدعم', 'The customer asked support'),
  STORE_CANNOT_FULFIL: w('المتجر لا يستطيع التنفيذ', 'The store cannot fulfil it'),
  NO_COURIER_AVAILABLE: w('لا يوجد مندوب متاح', 'No courier available'),
  DUPLICATE_ORDER: w('طلب مكرر', 'Duplicate order'),
  SUSPECTED_FRAUD: w('اشتباه في احتيال', 'Suspected fraud'),
  UNAVAILABLE_CANCEL_POLICY: w('صنف غير متوفر', 'An item was unavailable'),
  UNAVAILABLE_MINIMUM_NOT_MET: w(
    'أقل من الحد الأدنى بعد حذف صنف',
    'Below the minimum without an unavailable item',
  ),
  UNAVAILABLE_NOTHING_REMAINS: w('كل الأصناف غير متوفرة', 'Every item was unavailable'),
  AMENDMENT_DECLINED: w('رفض العميل تعديل الطلب', 'The customer declined a change'),
  AMENDMENT_RESPONSE_TIMEOUT: w('لم يرد العميل على التعديل', 'No answer about a change'),
  CUSTOMER_UNREACHABLE: w('تعذّر الوصول إلى العميل', 'Customer unreachable'),
  INCORRECT_ADDRESS: w('عنوان غير صحيح', 'Incorrect address'),
  CUSTOMER_REFUSED: w('رفض العميل الطلب', 'Customer refused the order'),
  COURIER_PROBLEM: w('مشكلة لدى المندوب', 'Courier problem'),
  MERCHANT_ERROR: w('خطأ من التاجر', 'Merchant error'),
  GOODS_DAMAGED_OR_MISSING: w('بضاعة تالفة أو ناقصة', 'Goods damaged or missing'),
  PLATFORM_FAILURE: w('عطل في المنصة', 'Platform failure'),
  SAFETY_INCIDENT: w('حادث يتعلق بالسلامة', 'Safety incident'),
  OTHER: w('سبب آخر', 'Other'),
};

/** A new code prints as it is rather than failing the report. */
export const reasonName = (code: string, language: DocumentLanguage) =>
  REASONS[code]?.[language] ?? code;
