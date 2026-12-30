import type { claimErrorsEn, claimsEn } from './claims.en';

export const claimsAr: typeof claimsEn = {
  tab: 'بلاغات الأصناف',
  intro:
    'أصناف أبلغ العملاء أنها خاطئة أو ناقصة في طلبات مُسلَّمة. ردّوا على كل بلاغ والمنصة تقرر. عدم الرد لا يوقف القرار.',
  none: 'لا توجد بلاغات.',
  loadMore: 'المزيد',
  order: 'الطلب',
  kind: { WRONG: 'صنف خاطئ', MISSING: 'صنف ناقص' },
  status: {
    OPEN: 'مفتوح',
    REPLACEMENT_OFFERED: 'عُرض بديل',
    REPLACEMENT_ACCEPTED: 'قُبل البديل: أرسلوه',
    PROPOSED: 'قيد البت',
    DECIDED: 'تم البت',
    REPLACED: 'استُبدل الصنف',
  },
  note: 'ملاحظة العميل',
  photo: 'فتح الصورة',
  answerBy: 'آخر موعد للرد',
  yourAnswer: 'ردكم',
  response: { AGREE: 'نوافق', DISAGREE: 'لا نوافق', UNSURE: 'لسنا متأكدين' },
  answerNote: 'ملاحظة (اختيارية)',
  send: 'إرسال الرد',
  result: {
    STORE_AT_FAULT: 'القرار: المتجر هو المخطئ',
    PLATFORM_AT_FAULT: 'القرار: المنصة هي المخطئة',
    NOT_PROVED: 'القرار: لم يثبت',
    CAUSE_UNKNOWN: 'القرار: السبب مجهول',
  },
  storeDebit: 'يُخصم من تسويتكم',
  replacement: {
    title: 'إرسال الصنف بدلًا من ذلك',
    help: 'اعرضوا إرسال الصنف بأنفسكم بدل الاسترداد. العميل يختار. العرض مرة واحدة.',
    offer: 'عرض بديل',
    note: 'رسالة (اختيارية)',
    withdraw: 'سحب العرض',
    waiting: 'عُرض، بانتظار العميل',
    accepted: 'قبل العميل. أرسلوا الصنف.',
    declined: 'رفض العميل.',
    DELIVERED: 'وصل الصنف.',
    NOT_DELIVERED: 'لم يصل الصنف.',
    WITHDRAWN: 'سُحب العرض.',
  },
};

export const claimErrorsAr: typeof claimErrorsEn = {
  CLAIM_NOT_FOUND: 'هذا البلاغ غير موجود.',
  CLAIM_STATE_CONFLICT: 'لم يعد البلاغ يسمح بهذا. أعد تحميل الصفحة.',
  CLAIM_ALREADY_ANSWERED: 'سبق الرد على هذا البلاغ.',
  REPLACEMENT_ALREADY_OFFERED: 'سبق عرض بديل.',
};
