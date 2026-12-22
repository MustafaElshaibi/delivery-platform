import type { Locale } from './locale';

/**
 * Arabic texts of the business policies (DC-001). The API's policy registry defines every policy
 * with English texts; the console shows those in English and these in Arabic. A policy or field
 * missing here falls back to the API's English text, so a new policy never shows up blank.
 */
interface PolicyTexts {
  title: string;
  description: string;
  appliesTo: string;
  fields: Record<string, string>;
}

const AR: Record<string, PolicyTexts> = {
  'maps.providers': {
    title: 'مزوّدو الخرائط',
    description:
      'مزوّد كل خدمة من خدمات الخرائط ونص الإسناد ومدة حفظ النتائج. لا تعمل أي خدمة قبل اختيار مزوّد.',
    appliesTo: 'المرة التالية التي تسأل فيها شاشة أو خدمة عن المزوّد المستخدم.',
    fields: {},
  },
  'dispatch.radii': {
    title: 'نطاقات البحث عن مندوب',
    description:
      'المسافات من الفرع التي يُبحث فيها تباعًا عن مندوب متصل (خط مستقيم). الأخيرة هي الحد الأقصى.',
    appliesTo: 'خطوة البحث التالية لكل توصيل قيد البحث. لا يتغير مندوب سبق تعيينه.',
    fields: { stepsMeters: 'النطاقات، من الأصغر' },
  },
  'dispatch.timing': {
    title: 'توقيت التوزيع',
    description:
      'يبدأ البحث قبل انتهاء تقدير التحضير بهذه المدة (تقدير للتخطيط وليس زمن وصول فعليًا)؛ والمهلة المتاحة للمندوب للرد على العرض؛ ومدى حداثة الموقع المطلوبة.',
    appliesTo:
      'التوصيلات والعروض المنشأة بعد التغيير. تبقى أوقات التوزيع ومهل العروض القائمة كما هي.',
    fields: {
      leadTimeMinutes: 'البدء قبل الجاهزية بـ',
      offerTtlSeconds: 'ينتهي العرض بعد',
      locationMaxAgeSeconds: 'يجب ألا يكون الموقع أقدم من',
    },
  },
  'dispatch.escalation': {
    title: 'التصعيد إلى العمليات',
    description: 'يُحال التوصيل قيد البحث للتعيين اليدوي بعد هذا العدد من العروض أو الدقائق.',
    appliesTo: 'خطوة البحث التالية لكل توصيل قيد البحث.',
    fields: { afterOffers: 'بعد عدد عروض', afterMinutes: 'أو بعد بحث لمدة' },
  },
  'dispatch.store_leg': {
    title: 'دور موصّلي التاجر قبل المنصة',
    description:
      'للفروع التي تبدأ بموصّليها: بعد هذا العدد من العروض أو الدقائق دون قبول أحدهم، ينتقل التوصيل إلى موصّلي المنصة (D-014).',
    appliesTo: 'خطوة البحث التالية لكل توصيل ما زال معروضاً على موصّلي الفرع.',
    fields: { maxOffers: 'بحد أقصى من العروض', maxMinutes: 'بحد أقصى للانتظار' },
  },
  'order.acceptance': {
    title: 'قبول التاجر',
    description: 'المهلة المتاحة للفرع لقبول طلب جديد، ومتى يُذكَّر.',
    appliesTo: 'الطلبات المقدَّمة بعد التغيير. المهل القائمة محفوظة في كل طلب.',
    fields: { timeoutMinutes: 'ينتهي الطلب بعد', reminderMinutes: 'تذكير الفرع بعد' },
  },
  'ordering.amendments': {
    title: 'الرد على الأصناف غير المتوفرة',
    description:
      'مهلة رد العميل والإجراء المتخذ عند انتهاء مهلة التعديل الذي ينتظر موافقته (D-027).',
    appliesTo: 'التعديلات الجديدة في هذا السوق؛ يحتفظ كل تعديل بمهلته وإجراء انتهائها.',
    fields: { responseSeconds: 'مهلة الرد', onExpiry: 'عند انتهاء المهلة' },
  },
  'checkout.quote': {
    title: 'صلاحية عرض السعر',
    description: 'المدة التي يمكن خلالها تأكيد عرض سعر الدفع.',
    appliesTo: 'عروض الأسعار المنشأة بعد التغيير.',
    fields: { validityMinutes: 'صالح لمدة' },
  },
  'customer.cash_orders': {
    title: 'الطلبات النقدية النشطة لكل عميل',
    description:
      'العملاء الذين أكملوا العدد المحدد من الطلبات على الأقل (مع عمر الحساب) يُعدّون عملاء ثابتين ويمكن أن تكون لديهم طلبات نقدية جارية أكثر في الوقت نفسه (D-021). تُحتسب الطلبات المكتملة فقط.',
    appliesTo: 'تقديم الطلب التالي. لا تتأثر الطلبات القائمة.',
    fields: {
      newActiveOrders: 'العملاء الجدد: الطلبات النقدية النشطة',
      establishedActiveOrders: 'العملاء الثابتون: الطلبات النقدية النشطة',
      establishedAfterCompletedOrders: 'يصبح ثابتًا بعد طلبات مكتملة',
      minAccountAgeDays: 'وعمر الحساب على الأقل',
    },
  },
  'delivery.unreachable': {
    title: 'تعذّر الوصول إلى العميل',
    description:
      'قبل الإبلاغ عن «تعذّر الوصول إلى العميل» يجب أن يسجّل المندوب هذا العدد من محاولات الاتصال وأن ينتظر هذه المدة بعد الانطلاق (D-009).',
    appliesTo: 'بلاغ التعثر التالي.',
    fields: { minContactAttempts: 'محاولات الاتصال', waitMinutes: 'الانتظار على الأقل' },
  },
  'delivery.tracking': {
    title: 'تتبّع العميل المباشر',
    description:
      'متى يرى العميل موقع المندوب لطلبه: لا يظهر قبل الاستلام من المتجر ولا بعد انتهاء التوصيل، ولا يظهر إلا موقع حديث مقبول، مقرَّبًا من الخادم. القيم الافتراضية قيم هندسية غير معتمدة.',
    appliesTo: 'فورًا، على الموقع التالي المعروض.',
    fields: {
      enabled: 'إظهار الموقع',
      visibleFrom: 'يظهر بدءًا من',
      maxAgeSeconds: 'إخفاء الموقع الأقدم من',
      minIntervalSeconds: 'تحديث العميل على الأكثر كل',
      decimals: 'منازل الإحداثيات العشرية',
    },
  },
  'delivery.pin': {
    title: 'رمز تأكيد التسليم',
    description:
      'للتوصيلات التي تحتاج رمز العميل (D-025): عدد الرموز الخاطئة المسموح بها قبل أن يصبح تأكيد التسليم بيد الدعم فقط، ومدة صلاحية الرمز بعد إصداره. يمكن للعميل طلب رمز جديد؛ وتبقى المحاولات الخاطئة محسوبة.',
    appliesTo: 'المناديب المعيَّنون بعد التغيير. الرموز الصادرة تحتفظ بحدودها.',
    fields: {
      maxAttempts: 'الرموز الخاطئة المسموح بها',
      validityMinutes: 'صلاحية الرمز',
      maxIssues: 'عدد الرموز التي يمكن للعميل طلبها',
    },
  },
  'delivery.pin_risk': {
    title: 'رمز التسليم للتوصيلات النقدية الأعلى خطورة',
    description:
      'أي التوصيلات النقدية تحتاج رمز العميل إضافة إلى حد المبلغ (D-025): كل الطلبات النقدية، أو طلبات العملاء غير الموثوقين بعد (قاعدة D-021 في هذا السوق)، أو العملاء الذين تسببوا في هذا العدد على الأقل من التوصيلات الفاشلة (تعذّر الوصول، عنوان خاطئ، رفض) خلال المدة المحددة. القيمة 0 تعني إيقاف هذه القاعدة. التوصيلات المدفوعة إلكترونيًا تحتاج الرمز دائمًا.',
    appliesTo: 'الطلبات المقبولة بعد التغيير.',
    fields: {
      allCashOrders: 'كل طلب نقدي',
      newCustomers: 'العملاء غير الموثوقين بعد',
      failedDeliveriesAtLeast: 'توصيلات فاشلة بسبب العميل، على الأقل',
      failedDeliveriesLookbackDays: 'خلال آخر',
    },
  },
  'delivery.pin_cash_threshold': {
    title: 'رمز التسليم للتوصيلات النقدية الكبيرة',
    description:
      'التوصيلات النقدية التي يُحصَّل فيها هذا المبلغ على الأقل تحتاج رمز العميل عند التسليم (قاعدة النقد عالي المخاطر في D-025). التوصيلات المدفوعة إلكترونيًا تحتاجه دائمًا. من دون قيمة لا تحتاجه التوصيلات النقدية.',
    appliesTo: 'الطلبات المقبولة بعد التغيير.',
    fields: { atOrAbove: 'المبلغ المحصَّل على الأقل' },
  },
  'platform.branding': {
    title: 'هوية المنصة',
    description:
      'هوية وصّل الواحدة في التطبيقات والبوابات والرسائل والإيصالات: الأسماء بالعربية والإنجليزية، والألوان، والشعارات، وروابط الدعم والروابط القانونية. يمكن لسوق أن يستبدلها بنص خاص به. أسماء التطبيقات الأصلية وأيقوناتها وصفحات المتاجر تُحدَّد عند بناء التطبيق، لا هنا.',
    appliesTo:
      'فورًا: تأخذ التطبيقات والبوابات الهوية الجديدة عند تحديثها التالي (وتحتفظ بآخر هوية صالحة).',
    fields: {
      nameAr: 'اسم المنصة (عربي)',
      nameEn: 'اسم المنصة (إنجليزي)',
      courierAppNameAr: 'اسم تطبيق المندوب (عربي)',
      courierAppNameEn: 'اسم تطبيق المندوب (إنجليزي)',
      merchantPortalNameAr: 'اسم بوابة التجار (عربي)',
      merchantPortalNameEn: 'اسم بوابة التجار (إنجليزي)',
      adminPortalNameAr: 'اسم بوابة الإدارة (عربي)',
      adminPortalNameEn: 'اسم بوابة الإدارة (إنجليزي)',
      descriptionAr: 'الوصف (عربي)',
      descriptionEn: 'الوصف (إنجليزي)',
      primaryColor: 'اللون الأساسي',
      secondaryColor: 'اللون الثانوي',
      accentColor: 'لون التمييز',
      defaultTheme: 'المظهر الافتراضي',
      logoLightFileId: 'شعار للخلفيات الفاتحة',
      logoDarkFileId: 'شعار للخلفيات الداكنة',
      faviconFileId: 'أيقونة المتصفح',
      supportPhone: 'هاتف الدعم',
      supportEmail: 'بريد الدعم',
      websiteUrl: 'الموقع',
      termsUrl: 'شروط الاستخدام',
      privacyUrl: 'سياسة الخصوصية',
      facebookUrl: 'فيسبوك',
      instagramUrl: 'إنستغرام',
      xUrl: 'إكس',
      companyLegalName: 'الاسم القانوني للشركة',
    },
  },
  'courier.cash_limit': {
    title: 'حد النقد لدى المندوب',
    description:
      'أقصى نقد يجوز أن يحمله المندوب: النقد المحصَّل ولم يُسلَّم بعد، ونقد التوصيلات الجارية، والتوصيل الجديد. من دون حد لا تُعرض التوصيلات النقدية ولا تُعيَّن (D-012).',
    appliesTo: 'قبول العرض أو التعيين التالي. النقد المحمول فعلًا لا يُمحى أبدًا.',
    fields: { limit: 'الحد' },
  },
  'customer.no_show_review': {
    title: 'مراجعة تعذّر الاستلام',
    description:
      'العميل الذي تسبب في هذا العدد من التوصيلات الفاشلة (المؤكدة عند حل البلاغ) خلال المدة لا يستطيع تقديم طلبات نقدية جديدة حتى تراجع العمليات حالته وترفع الحظر (D-021).',
    appliesTo: 'تقديم الطلب التالي. الطلبات المقدمة لا تتأثر.',
    fields: { noShows: 'التوصيلات الفاشلة', windowDays: 'خلال' },
  },
  'order.minimum': {
    title: 'الحد الأدنى للطلب',
    description:
      'أقل مجموع أصناف تقبله المنصة، حسب السوق أو المدينة أو منطقة التوصيل (D-011). يمكن للفرع طلب حد أعلى؛ ويُطبَّق الأعلى منهما.',
    appliesTo: 'عروض الأسعار والطلبات بعد التغيير، بما فيها تأكيد عرض سابق.',
    fields: { amount: 'الحد الأدنى لمجموع الأصناف' },
  },
  'payment.methods': {
    title: 'طرق الدفع',
    description:
      'طرق الدفع المتاحة للعملاء (D-018). يتطلب الدفع عند الاستلام أيضًا حدًا نقديًا للمندوب في السوق. يتطلب الدفع بالبطاقة مهلة دفع ومسار مزوّد مفعّل.',
    appliesTo:
      'عروض الأسعار والطلبات بعد التغيير، بما فيها تأكيد عرض سابق. الطلبات المقدمة تحتفظ بطريقتها.',
    fields: { cashOnDelivery: 'الدفع عند الاستلام', card: 'الدفع بالبطاقة (صفحة مستضافة)' },
  },
  'payments.online_collection': {
    title: 'مهلة الدفع الإلكتروني',
    description:
      'المدة التي يملكها العميل لدفع الطلب الإلكتروني، وفترة السماح بعدها، وعدد المحاولات المسموحة (ADR-0036). لا توجد مهلة معتمدة بعد (D-029)، فيبقى الدفع الإلكتروني غير متاح حتى تحددها المالية.',
    appliesTo:
      'الطلبات الإلكترونية المقدمة بعد التغيير. يحتفظ كل طلب بالمهلة والسماح وعدد المحاولات المقدمة معه.',
    fields: {
      paymentWindowSeconds: 'مهلة الدفع',
      expiryGraceSeconds: 'فترة السماح بعد المهلة',
      maxAttemptsPerPayment: 'عدد محاولات الدفع المسموحة',
    },
  },
  'courier.cash_remittance': {
    title: 'تسليم نقد المندوب',
    description:
      'النقد الذي يحمله المندوب أطول من هذه المدة يُعلَّم متأخرًا في المطابقة اليومية (D-012: يوميًا افتراضيًا). هذا تنبيه فقط؛ لا يوقف المندوب ولا يسجّل عجزًا.',
    appliesTo: 'المطابقة التالية وشاشة المطابقة.',
    fields: { dueAfterHours: 'يُسلَّم خلال' },
  },
  'settlement.merchant_schedule': {
    title: 'جدول تسوية التجار',
    description: 'متى تُقفل فترة كشف تسوية التاجر ومتى يُنشأ الكشف. المنطقة الزمنية مطلوبة.',
    appliesTo: 'مواعيد الإقفال من لحظة سريان التغيير. تحتفظ الدورات المنشأة سابقًا بمواعيدها.',
    fields: {
      frequency: 'التكرار',
      weekday: 'يوم الأسبوع (1 = الاثنين)',
      dayOfMonth: 'يوم الشهر',
      cutoffLocalTime: 'وقت الإقفال (HH:mm)',
      timeZone: 'المنطقة الزمنية',
      generationDelayMinutes: 'إنشاء الكشف بعد الإقفال بـ',
      minimumPayoutMinor: 'الحد الأدنى للدفع',
    },
  },
  'settlement.courier_schedule': {
    title: 'جدول أرباح المناديب',
    description: 'متى تُقفل فترة كشف أرباح المندوب ومتى يُنشأ الكشف. المنطقة الزمنية مطلوبة.',
    appliesTo: 'مواعيد الإقفال من لحظة سريان التغيير. تحتفظ الدورات المنشأة سابقًا بمواعيدها.',
    fields: {
      frequency: 'التكرار',
      weekday: 'يوم الأسبوع (1 = الاثنين)',
      dayOfMonth: 'يوم الشهر',
      cutoffLocalTime: 'وقت الإقفال (HH:mm)',
      timeZone: 'المنطقة الزمنية',
      generationDelayMinutes: 'إنشاء الكشف بعد الإقفال بـ',
      minimumPayoutMinor: 'الحد الأدنى للدفع',
    },
  },
  'settlement.payouts': {
    title: 'دفعات التسوية',
    description:
      'كيف تُدفع الكشوف المعتمدة. لا طريقة مفعّلة حتى تُضبط، فلا يمكن دفع شيء. تتحمل المنصة رسوم التحويل (D-041).',
    appliesTo: 'الدفعات التي تُجهَّز بعد التغيير.',
    fields: {
      methods: 'الطرق المسموحة',
      proposalExpiryHours: 'تنتهي صلاحية الاقتراح بعد',
      feeBearer: 'من يتحمل الرسوم',
      maxSinglePayoutMinor: 'أكبر دفعة واحدة',
    },
  },
  'settlement.reconciliation': {
    title: 'مطابقة الدفعات غير المؤكدة',
    description:
      'الدفعة المرسلة ذات النتيجة غير الواضحة لا تُسجَّل فاشلة إلا بعد هذا العمر، مع دليل، ومن شخص ثانٍ. القيمة الافتراضية أولية (D-033).',
    appliesTo: 'تسجيل النتيجة التالي.',
    fields: {
      notFoundMinAgeSeconds: 'يجوز تسجيل الفشل بعد',
      firstDelaySeconds: 'أول فحص لدى المزوّد بعد',
      multiplierBps: 'معامل التباعد (بنقاط الأساس)',
      maxDelaySeconds: 'أطول فاصل بين فحصين',
      escalateAfterChecks: 'التصعيد إلى المالية بعد عدد من الفحوص',
      escalateAfterSeconds: 'التصعيد إلى المالية بعد عمر',
      processingStaleSeconds: 'أقصى مدة لبقاء دفعة المزوّد قيد المعالجة',
      notFoundConfirmations: 'عدد فحوص «غير موجود» (بفارق ساعة) قبل الاقتراح',
      sweepSeconds: 'فاصل دورة المطابقة',
      providerTimeoutSeconds: 'يُعدّ طلب المزوّد غير معروف النتيجة بعد',
    },
  },
  'ledger.adjustments': {
    title: 'التسويات المحاسبية',
    description:
      'التسويات المعتمدة التي يجوز للمالية اقتراحها (يعتمد كل تسوية شخص ثانٍ) ومدة بقاء الاقتراح مفتوحًا. تسوية استرداد دين المندوب تحتاج أيضًا تفعيل استرداد ديون المندوبين في السوق. لا يمكن بعدُ تفعيل تخفيض الأجر أو شطب ديون التجار.',
    appliesTo: 'الاقتراحات الجديدة.',
    fields: {
      proposalExpiryHours: 'ينتهي الاقتراح بعد',
      enabledTemplates: 'التسويات المفعّلة',
    },
  },
  'settlement.courier_receivable_offset': {
    title: 'استرداد ديون المندوب من أرباحه',
    description:
      'هل يجوز للمالية اقتراح تسوية لكل حالة تسترد دينًا مراجَعًا على المندوب من أرباحه (D-038). لا يُخصم الدين تلقائيًا أبدًا، وكل حالة تحتاج شخصين. متوقف افتراضيًا.',
    appliesTo: 'الاقتراحات الجديدة في هذا السوق.',
    fields: { enabled: 'السماح بتسويات الاسترداد' },
  },
  'payments.reconciliation': {
    title: 'مطابقة المدفوعات غير المؤكدة',
    description:
      'كيف يتحقق النظام من نتائج الدفع والاسترداد غير المؤكدة لدى المزوّد ومتى يُبلَّغ شخص (ADR-0036). القيم أولية بانتظار D-033. لا شيء هنا يسجّل مبلغًا على أنه مدفوع أو مسترد.',
    appliesTo: 'الفحص التالي لكل حالة مفتوحة.',
    fields: {
      firstDelaySeconds: 'أول فحص بعد',
      multiplierBps: 'معامل التباعد (بنقاط الأساس)',
      maxDelaySeconds: 'أطول فاصل بين فحصين',
      escalateAfterChecks: 'التصعيد بعد عدد من الفحوص',
      escalateAfterSeconds: 'التصعيد بعد عمر',
      attemptPendingSeconds: 'أقصى مدة لبقاء الدفع قيد المعالجة',
      refundPendingSeconds: 'أقصى انتظار لتأكيد الاسترداد',
      idempotencyReplayWindowSeconds: 'مهلة إعادة إرسال طلب المزوّد',
      providerNotFoundMinAgeSeconds: 'يمكن اقتراح «غير موجود» بعد',
      notFoundConfirmations: 'عدد نتائج «غير موجود» المطلوبة',
      sweepSeconds: 'فاصل دورة الفحص',
    },
  },
  'payments.webhooks': {
    title: 'معالجة إشعارات الدفع (Webhooks)',
    description:
      'مدى صرامة ومدى صبر النظام في معالجة إشعارات مزوّد الدفع (ADR-0036). فحص التوقيع والبيئة والحساب لا يمكن إيقافه، وتفاوت الوقت محدود.',
    appliesTo: 'الإشعارات المستلمة بعد التغيير.',
    fields: {
      toleranceSeconds: 'تفاوت وقت التوقيع',
      maxAttempts: 'المحاولات قبل اعتبار الحدث ميتًا',
      retryBaseSeconds: 'مهلة إعادة المحاولة الأولى',
      retryMaxSeconds: 'أطول مهلة لإعادة المحاولة',
      sweepSeconds: 'فاصل المسح الاستردادي',
      unqueuedAfterSeconds: 'إعادة الإدراج في الطابور إن لم يُلتقط بعد',
    },
  },
  'retention.notification_payloads': {
    title: 'مدة الاحتفاظ بمحتوى التنبيهات',
    description:
      'المدة التي يُحفظ فيها محتوى التنبيه داخل التطبيق (D-023)؛ بعدها يُمحى ولا يظهر في القائمة، ويبقى نوعه ومستلمه وأوقاته ونتيجة إرساله فقط. قيمة فنية أولية وليست مدة قانونية معتمدة.',
    appliesTo: 'التشغيل التالي. لا يمكن استعادة المحتوى المحذوف.',
    fields: { days: 'مدة الحفظ' },
  },
  'retention.message_addresses': {
    title: 'مدة الاحتفاظ بعناوين رسائل التحقق',
    description:
      'المدة التي يُحفظ فيها رقم الهاتف أو البريد الإلكتروني الذي أُرسل إليه الرمز مع الطلب (D-023). قيمة فنية أولية وليست مدة قانونية معتمدة.',
    appliesTo: 'التشغيل التالي. لا يمكن استعادة العناوين المحذوفة.',
    fields: { days: 'مدة الحفظ' },
  },
  'retention.courier_latest_positions': {
    title: 'مدة الاحتفاظ بآخر موقع للمندوب',
    description:
      'المدة التي يُحفظ فيها آخر موقع لمندوب خارج الخدمة وليس لديه توصيل (D-023). يبقى موقع المندوب المناوب أو المكلّف بتوصيل. قيمة فنية أولية وليست مدة قانونية معتمدة.',
    appliesTo: 'التشغيل التالي. يُخزَّن موقع جديد عند أول إرسال لاحق.',
    fields: { days: 'مدة الحفظ' },
  },
  'retention.audit_logs': {
    title: 'مدة الاحتفاظ بسجل التدقيق',
    description:
      'المدة التي تُحفظ فيها سجلات تسجيل الدخول وأمان الحساب وعرض الملفات الشخصية في سجل التدقيق (D-023). تبقى جميع سجلات التدقيق الأخرى. قيمة فنية أولية وليست مدة قانونية معتمدة.',
    appliesTo: 'التشغيل التالي. لا يمكن استعادة السجلات المحذوفة.',
    fields: { days: 'مدة الحفظ' },
  },
  'retention.payment_webhook_payloads': {
    title: 'مدة الاحتفاظ بمحتوى إشعارات الدفع',
    description:
      'المدة التي يُحفظ فيها محتوى حدث المزوّد المنقّى؛ بعدها يبقى سجل الحدث وبصمته فقط (D-023). قيمة فنية أولية وليست مدة قانونية معتمدة.',
    appliesTo: 'التشغيل التالي. لا يمكن استعادة المحتوى المحذوف.',
    fields: { days: 'مدة الحفظ' },
  },
  'retention.courier_location_pings': {
    title: 'مدة الاحتفاظ بسجل مواقع المندوبين',
    description:
      'المدة التي تُحفظ فيها نقاط موقع المندوب الخام (D-023). تُحذف النقاط الأقدم في التشغيل الليلي ما لم يشملها حجز قانوني. قيمة فنية أولية وليست مدة قانونية معتمدة.',
    appliesTo: 'التشغيل التالي. لا يمكن استعادة النقاط المحذوفة.',
    fields: { days: 'مدة الحفظ' },
  },
  'support.tickets': {
    title: 'تذاكر الدعم',
    description:
      'أقصى عدد من التذاكر غير المحلولة للحساب الواحد، ومدة إعادة فتح التذكرة المحلولة برد من صاحبها قبل إغلاقها.',
    appliesTo: 'التذاكر المفتوحة أو المجاب عليها بعد التغيير، والإغلاق التلقائي التالي.',
    fields: { maxOpenPerRequester: 'أقصى تذاكر مفتوحة', reopenWindowDays: 'مهلة إعادة الفتح' },
  },
  'reviews.rules': {
    title: 'التقييمات',
    description:
      'هل يقيّم العملاء الطلبات التي وصلتهم، ومدة ذلك، ومدة بقاء التقييم قابلًا للتعديل، وهل تظهر التعليقات للعامة (دون هوية العميل أبدًا)، وعدد التقييمات اللازم قبل إظهار معدّل الفرع.',
    appliesTo: 'الشاشة التالية والتقييم التالي. يحتفظ التقييم المكتوب بمهلة التعديل التي أُعطيت له.',
    fields: {
      enabled: 'التقييمات مفعّلة',
      windowDays: 'يمكن تقييم الطلب خلال',
      editWindowHours: 'يبقى التقييم قابلًا للتعديل',
      publicComments: 'إظهار التعليقات للعامة',
      minCountForAverage: 'عدد التقييمات اللازم لإظهار المعدّل',
    },
  },
  'merchant.invitation': {
    title: 'صلاحية دعوة التاجر',
    description: 'المدة التي يمكن خلالها قبول دعوة الانضمام إلى تاجر (D-022).',
    appliesTo: 'الدعوات المنشأة بعد التغيير.',
    fields: { validityHours: 'صالحة لمدة' },
  },
  'merchant.courier_nomination': {
    title: 'صلاحية ترشيح موصّل التاجر',
    description: 'المدة التي يمكن خلالها للشخص قبول ترشيح التاجر له موصّلاً (D-022).',
    appliesTo: 'الترشيحات المنشأة بعد التغيير.',
    fields: { validityDays: 'صالح لمدة' },
  },
};

/** The policy's texts in `locale`, falling back to the API's (English) texts. */
export function policyTexts(
  locale: Locale,
  definition: {
    key: string;
    title: string;
    description: string;
    appliesTo: string;
    fields: readonly { name: string; label: string }[];
  },
): PolicyTexts {
  const own = locale === 'ar' ? AR[definition.key] : undefined;
  return {
    title: own?.title ?? definition.title,
    description: own?.description ?? definition.description,
    appliesTo: own?.appliesTo ?? definition.appliesTo,
    fields: Object.fromEntries(
      definition.fields.map((f) => [f.name, own?.fields[f.name] ?? f.label]),
    ),
  };
}

/** Policy keys and field names with Arabic texts (for the coverage test). */
export const ARABIC_POLICY_TEXTS = AR;
