import type { storageEn, storeSettingsEn, storeSettingsErrorsEn } from './store-settings.en';

export const storeSettingsAr: typeof storeSettingsEn = {
  open: 'الإعدادات',
  title: (branch) => `إعدادات ${branch}`,
  delivery: 'من يوصّل',
  deliveryNote: 'الطلبات السابقة تبقى على الطريقة التي طُلبت بها.',
  deliveryHint: {
    PLATFORM_ONLY: 'مندوبو المنصة يوصّلون كل الطلبات.',
    STORE_ONLY:
      'مندوبو المتجر المقبولون فقط. إن لم يوجد مندوب لهذا الفرع فلن يستطيع العملاء الطلب. الدفع نقدًا فقط.',
    STORE_FIRST_THEN_PLATFORM:
      'يُعرض الطلب على مندوبي المتجر أولًا، وإن لم يقبله أحد انتقل إلى مندوبي المنصة. الدفع نقدًا فقط.',
  },
  inventory: 'المخزون',
  inventoryMode: { AVAILABILITY_ONLY: 'متوفر أو نافد', TRACKED: 'بالكميات' },
  inventoryHint: {
    AVAILABILITY_ONLY: 'يحدد المتجر أن المنتج متوفر أو نافد.',
    TRACKED:
      'لكل منتج كمية تنقص مع كل طلب. المنتج الذي لم تُدخل كميته يبدأ من 0 ويظهر نافدًا حتى يُدخل المتجر الكمية.',
  },
  saveDelivery: 'حفظ التوصيل',
  saveInventory: 'حفظ المخزون',
  saved: 'تم الحفظ.',
  removeMember: 'إزالة',
  removeMemberOf: (name) => `إزالة ${name}`,
  removeTitle: 'إزالة هذا العضو؟',
  removeText: (name) => `يفقد ${name} الوصول إلى هذا التاجر فورًا، ولا يعود إليه إلا بدعوة جديدة.`,
  removeConfirm: 'إزالة العضو',
  removed: (name) => `تمت إزالة ${name}.`,
};

export const storageAr: typeof storageEn = {
  title: 'تخزين الملفات',
  intro: 'حيث تُحفظ الصور والوثائق.',
  state: 'الحالة',
  ok: 'يعمل',
  notConfigured: 'غير مُعَدّ',
  unreachable: 'لا يمكن الوصول إليه',
  okText: 'يمكن رفع الملفات وفتحها.',
  notConfiguredText: 'رفع الملفات متوقف لأن إعدادات التخزين على الخادم ناقصة. كل ما عداه يعمل.',
  unreachableText:
    'لا يمكن رفع الملفات أو فتحها الآن. تأكد من أن خدمة التخزين تعمل وأن بيانات دخولها صحيحة.',
  publicBucket: 'الملفات العامة',
  publicHint: 'الشعارات وصور المنتجات واللافتات',
  privateBucket: 'الملفات الخاصة',
  privateHint: 'وثائق المندوبين والتجار وصور الإثبات',
  detail: 'رد خدمة التخزين',
  again: 'افحص مجددًا',
};

export const storeSettingsErrorsAr: typeof storeSettingsErrorsEn = {
  LAST_OWNER: 'يجب أن يبقى للتاجر مالك واحد على الأقل. ادعُ مالكًا آخر أولًا.',
  MEMBER_NOT_FOUND: 'أُزيل هذا العضو من قبل.',
  INVENTORY_MODE_LOCKED: 'هناك كميات محجوزة لطلبات مفتوحة؛ حاول بعد انتهائها.',
};
