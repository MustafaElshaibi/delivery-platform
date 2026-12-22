import type { courierErrorsEn, couriersEn } from './couriers.en';

/** Arabic texts of the merchant's couriers: exactly the keys of `couriers.en.ts`. */
export const couriersAr: typeof couriersEn = {
  link: 'المندوبون',
  title: (merchant: string) => `المندوبون · ${merchant}`,
  intro:
    'مندوبوك يوصلون طلبات فروعك فقط. النقد الذي يحصّلونه من توصيلاتك يكون بينهم وبينك، ولا تحتفظ به المنصة.',
  loadFailed: 'تعذّر تحميل المندوبين. حاول مجددًا.',
  list: 'مندوبوك',
  none: 'لا يوجد مندوبون بعد.',
  unnamed: 'بلا اسم',
  name: 'الاسم',
  phone: 'الهاتف',
  status: 'الحالة',
  branches: 'الفروع',
  vehicle: 'المركبة',
  allBranches: 'كل الفروع',
  otherBranch: 'فرع آخر',
  state: {
    APPLIED: 'بانتظار موافقة العمليات',
    APPROVED: 'معتمد',
    REJECTED: 'رفضته العمليات',
    SUSPENDED: 'موقوف',
    ENDED: 'انتهى التوظيف',
  },
  online: 'متصل',
  offline: 'غير متصل',
  onDelivery: 'يحمل توصيلة الآن',
  vehicles: {
    MOTORCYCLE: 'دراجة نارية',
    CAR: 'سيارة',
    BICYCLE: 'دراجة هوائية',
    ON_FOOT: 'سيرًا على الأقدام',
  },
  end: 'إنهاء التوظيف',
  endWarning: (name: string) =>
    `سيفقد ${name} صلاحية العمل مندوبًا لديك: لن تصله عروض أو توصيلات، وسيُسجَّل خروجه من تطبيق المندوب. ليعمل لديك مجددًا يلزم ترشيح جديد.`,
  endReason: 'السبب (يُسجَّل)',
  endConfirm: 'إنهاء التوظيف وسحب الصلاحية',
  endBlocked: 'هذا المندوب يحمل توصيلة. يمكنك إنهاء التوظيف بعد تسليمها أو نقلها إلى مندوب آخر.',
  ended: (name: string) => `انتهى توظيف ${name}.`,
  nominations: 'الترشيحات',
  noNominations: 'لا توجد ترشيحات بعد.',
  nominationStatus: {
    PENDING: 'بانتظار قبول الشخص',
    ACCEPTED: 'مقبول',
    DECLINED: 'مرفوض من الشخص',
    REVOKED: 'مسحوب',
    EXPIRED: 'منتهي الصلاحية',
  },
  expires: (when: string) => `تنتهي صلاحيته ${when}`,
  revoke: 'سحب الترشيح',
  confirmRevoke: (phone: string) => `هل تسحب ترشيح ${phone}؟`,
  nominateTitle: 'ترشيح مندوب',
  phoneField: 'رقم هاتف المندوب',
  phoneHint: 'مع رمز الدولة، مثل ‎+967771234567‎.',
  phoneInvalid: 'أدخل الرقم مع رمز الدولة، مبدوءًا بعلامة +.',
  chooseBranches: 'اختر فرعًا واحدًا على الأقل.',
  noBranches: 'أضف فرعًا قبل ترشيح مندوب.',
  allBranchesFuture: 'كل الفروع، بما فيها الفروع المستقبلية',
  nominate: 'ترشيح',
  nominated: (when: string) =>
    `أُنشئ الترشيح. على الشخص قبوله من الحساب الذي يملك رقم الهاتف هذا بعد التحقق منه، ثم تعتمده العمليات قبل أن يتمكن من التوصيل. تنتهي صلاحيته ${when}.`,
};

export const courierErrorsAr: typeof courierErrorsEn = {
  INVALID_PHONE: 'رقم الهاتف غير صالح.',
  INVALID_BRANCH_SCOPE: 'اختر كل الفروع، أو فرعًا واحدًا على الأقل.',
  NOMINATION_EXISTS: 'يوجد ترشيح لهذا الرقم بانتظار الرد.',
  NOMINATION_NOT_FOUND: 'لم يعد هذا الترشيح موجودًا.',
  NOMINATION_STATE_CONFLICT: 'لم يعد هذا الترشيح مفتوحًا.',
  NOMINATION_EXPIRED: 'انتهت صلاحية هذا الترشيح.',
  COURIER_NOT_FOUND: 'هذا المندوب غير متاح لحسابك.',
  COURIER_HAS_ACTIVE_DELIVERY:
    'المندوب يحمل توصيلة. أنهِ التوظيف بعد تسليمها أو نقلها إلى مندوب آخر.',
  COURIER_EMPLOYMENT_ENDED: 'انتهى هذا التوظيف من قبل.',
  COURIER_STATE_CONFLICT: 'لا يوجد توظيف لإنهائه لهذا المندوب.',
};
