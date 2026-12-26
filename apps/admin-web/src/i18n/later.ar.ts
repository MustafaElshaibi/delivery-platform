import type { LaterMessages } from './later.en';

export const laterAr: LaterMessages = {
  window: (day, from, to) => `${day}، ${from}–${to}`,
  badge: 'لوقت لاحق',
  deliveryWindow: 'فترة التوصيل',
  cancelUntil: 'يستطيع العميل الإلغاء حتى',
  onlyLater: 'الطلبات لوقت لاحق فقط',
  allowType: 'الطلب لوقت لاحق',
  allowTypeIn: (market) => `الطلب لوقت لاحق في ${market}`,

  attention: {
    title: 'طلبات لاحقة تحتاج متابعة',
    intro:
      'الأوقات بتوقيت مدينة المتجر. لا يتغير شيء تلقائيًا: اتصل بالمتجر، وألغِ الطلب من صفحته إن تعذّر توصيله.',
    problem: 'المشكلة',
    startBy: 'بدء التحضير قبل',
    phone: 'هاتف المتجر',
    noPhone: 'لا يوجد هاتف محفوظ',
    truncated: 'لا تظهر كل هذه الطلبات في القائمة.',
    issues: {
      UNANSWERED: 'المتجر لم يرد',
      NOT_STARTED: 'التحضير لم يبدأ',
      NO_COURIER: 'لا يوجد مندوب بعد',
      STORE_UNAVAILABLE: 'المتجر مغلق أو موقوف في هذه الفترة',
    },
  },

  store: {
    open: 'الطلب لوقت لاحق',
    title: (name) => `الطلب لوقت لاحق: ${name}`,
    readOnly: 'يضبط المتجر هذه الإعدادات من بوابته.',
    state: 'الحالة الآن',
    offered: 'يستطيع العملاء اختيار وقت لاحق.',
    unavailable: {
      OFF_IN_MARKET: 'غير معروض: متوقف في السوق (سياسة «الطلبات لوقت لاحق»).',
      STORE_TYPE_NOT_ALLOWED: 'غير معروض: هذا النوع من المتاجر غير مسموح له في السوق.',
      STOCK_COUNTED: 'غير معروض: الفرع الذي يعدّ المخزون لا يستقبل طلبات لاحقة بعد.',
      SWITCHED_OFF: 'غير معروض: لم يشغّله المتجر.',
      STORE_NOT_ACTIVE: 'غير معروض الآن: الفرع غير نشط.',
    },
    enabled: 'شغّله المتجر',
    on: 'نعم',
    off: 'لا',
    notice: 'أقل مهلة',
    perWindow: 'الطلبات لكل فترة',
    minutes: (n) => `${n} دقيقة`,
    marketValue: (value) => `${value} (قيمة السوق)`,
    close: 'إغلاق',
  },
};
