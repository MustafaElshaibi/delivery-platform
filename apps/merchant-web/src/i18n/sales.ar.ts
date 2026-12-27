import type { salesEn } from './sales.en';

/** Arabic plural forms: 1, 2, 3–10, then 11 and more (and 0). */
function plural(n: number, one: string, two: string, few: string, many: string): string {
  if (n === 1) return one;
  if (n === 2) return two;
  return `${n} ${n >= 3 && n <= 10 ? few : many}`;
}

/** Arabic texts of the sales page (T-MERCHANT-011). */
export const salesAr: typeof salesEn = {
  tab: 'المبيعات',
  notAllowed: 'المبيعات تظهر للمالك والمدير فقط.',
  loadFailed: 'تعذّر تحميل المبيعات.',
  period: 'الفترة',
  periods: { 1: 'اليوم', 7: '7 أيام', 30: '30 يومًا', 90: '90 يومًا' },
  compared: {
    1: 'مقارنةً بالأمس حتى هذا الوقت',
    7: 'مقارنةً بالأيام السبعة السابقة حتى هذا الوقت',
    30: 'مقارنةً بالثلاثين يومًا السابقة حتى هذا الوقت',
    90: 'مقارنةً بالتسعين يومًا السابقة حتى هذا الوقت',
  },
  figures: {
    sales: 'المبيعات',
    delivered: 'الطلبات المسلَّمة',
    average: 'متوسط الطلب',
    lost: 'طلبات خسرها المتجر',
  },
  lostHint: 'مرفوضة أو لم يُرد عليها في الوقت',
  salesHint: 'المنتجات فقط بعد عروضك',
  before: 'السابق:',
  noAverage: 'لا طلب مسلَّم بعد',
  perDay: 'المبيعات حسب اليوم',
  perDayEmpty: 'لا مبيعات في هذه الفترة.',
  delivered: (n: number) => plural(n, 'طلب مسلَّم واحد', 'طلبان مسلَّمان', 'طلبات مسلَّمة', 'طلبًا مسلَّمًا'),
  hours: 'متى تصل الطلبات',
  hoursIntro: 'كل الطلبات في هذه الفترة حسب ساعة اليوم.',
  hoursEmpty: 'لا طلبات في هذه الفترة.',
  placed: (n: number) => plural(n, 'طلب واحد', 'طلبان', 'طلبات', 'طلبًا'),
  hour: (from: string, to: string) => `${from}–${to}`,
  asTable: 'عرض الأرقام',
  day: 'اليوم',
  time: 'الوقت',
  orders: 'الطلبات',
  products: 'المنتجات الأكثر مبيعًا',
  productsEmpty: 'تظهر المنتجات هنا بعد تسليم أول طلب.',
  product: 'المنتج',
  sold: 'الكمية',
  outcomes: 'ماذا حدث للطلبات',
  outcome: {
    placed: 'كل الطلبات',
    delivered: 'سُلِّمت',
    open: 'قيد التنفيذ',
    rejected: 'رفضها المتجر',
    unanswered: 'لم يُرد عليها في الوقت',
    cancelled: 'أُلغيت',
    notDelivered: 'تعذّر تسليمها',
  },
  whyRejected: 'لماذا رفض المتجر الطلبات',
  speed: 'سرعة المتجر',
  answer: 'لقبول الطلب',
  prepare: 'لتحضير الطلب',
  minutes: (n: number) => plural(n, 'دقيقة واحدة', 'دقيقتان', 'دقائق', 'دقيقة'),
  noTimes: 'غير معروف بعد',
  rating: 'تقييم العملاء',
  note: 'يُحسب الطلب في يوم وصوله، ويصبح من المبيعات بعد تسليمه. لا تشمل المبيعات رسوم التوصيل ولا عمولة المنصة ولا المبالغ المستردة لاحقًا. ما يُدفع لك موجود في كشوف الحساب.',
};
