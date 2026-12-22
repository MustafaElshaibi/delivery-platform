import type { merchantCourierErrorsEn, merchantCouriersEn } from './merchant-couriers.en';

/** Arabic texts of merchant couriers and legs: exactly the keys of `merchant-couriers.en.ts`. */
export const merchantCouriersAr: typeof merchantCouriersEn = {
  kindFilter: 'نوع المندوب',
  allKinds: 'كل الأنواع',
  kind: { PLATFORM: 'مندوب المنصة', MERCHANT: 'مندوب المتجر' },
  worksFor: (merchant: string) => `يعمل لدى ${merchant}`,
  employmentEnded: 'أنهى المتجر التوظيف',
  cashNote: (merchant: string) =>
    `النقد الذي يحصّله هذا المندوب في توصيلات المتجر يبقى لدى ${merchant} وليس لدى المنصة. لا تحدد المنصة له حدًّا للنقد ولا أجرًا ولا مكافأة.`,
  theStore: 'المتجر',
  legLabel: 'التوصيل بواسطة',
  leg: { STORE: 'مندوب المتجر', PLATFORM: 'مندوب المنصة' },
  fits: {
    PLATFORM: 'لا يمكن تعيين سوى مندوبي المنصة لهذه التوصيلة.',
    STORE_ONLY: 'لا يمكن تعيين سوى مندوبي المتجر؛ فهذا المتجر لا يستخدم مندوبي المنصة.',
    STORE_FIRST:
      'لا يمكن تعيين سوى مندوبي المتجر. لتعيين مندوب من المنصة، حوّل التوصيلة أولًا إلى مندوبي المنصة.',
    STORE_CUSTODY: 'لا يمكن أن يتولى هذه التوصيلة سوى مندوبي المتجر.',
  },
  noStoreCourier: 'لا يوجد مندوب لهذا المتجر متصل ومتفرغ الآن.',
  toPlatform: 'تحويل إلى مندوبي المنصة',
  toPlatformHelp:
    'يتوقف انتظار مندوبي المتجر وتُعرض التوصيلة على مندوبي المنصة. لا يتغير ما يدفعه العميل، وتصبح رسوم التوصيل للمنصة. لا يمكن إعادتها إلى المتجر.',
  toPlatformReason: 'السبب (يُسجَّل في سجل التدقيق)',
  toPlatformDone: (ref: string) => `الطلب ${ref} معروض الآن على مندوبي المنصة.`,
  custodyLabel: 'النقد لدى',
  custody: {
    PLATFORM: 'المندوب لحساب المنصة',
    MERCHANT: 'المتجر (خارج دفاتر المنصة)',
  },
  closeNoEffect: 'إغلاق دون أثر في الدفاتر',
  noEffect: 'أُغلق دون أثر في الدفاتر',
};

export const merchantCourierErrorsAr: typeof merchantCourierErrorsEn = {
  CASH_HELD_BY_MERCHANT:
    'المتجر يحتفظ بهذا النقد فلا تُسجَّل له قيود: لا يمكن إغلاقه إلا دون أثر في الدفاتر.',
  RESOLUTION_NOT_ALLOWED: 'فرق نقد المنصة يجب أن يُسوّى من خلال الدفاتر.',
  DELIVERY_NOT_ON_STORE_LEG: 'لم تعد هذه التوصيلة بانتظار مندوب المتجر. أُعيد تحميلها.',
  DELIVERY_VERSION_CONFLICT: 'تغيّرت التوصيلة في الأثناء. أُعيد تحميلها؛ حاول مجددًا.',
  COURIER_EMPLOYMENT_ENDED:
    'أنهى المتجر هذا التوظيف. يحتاج الشخص إلى ترشيح جديد أو طلب انضمام خاص به.',
};
