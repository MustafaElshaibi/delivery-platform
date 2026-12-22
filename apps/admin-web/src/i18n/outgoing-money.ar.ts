import type { outgoingEn, outgoingErrorsEn } from './outgoing-money.en';

export const outgoingErrorsAr: typeof outgoingErrorsEn = {
  OUTGOING_HOLD_ALREADY_ACTIVE: 'الأموال الصادرة موقوفة يدويًا من قبل.',
  OUTGOING_NOT_HELD: 'الأموال الصادرة غير موقوفة، فلا يوجد ما يُرفع.',
  OUTGOING_RELEASE_PENDING: 'يوجد طلب رفع ينتظر شخصًا ثانيًا.',
  OUTGOING_NO_PENDING_RELEASE: 'لم يعد طلب الرفع هذا في الانتظار. أُعيد تحميل الصفحة.',
  OUTGOING_IDENTITY_CHANGED:
    'تغيّرت قاعدة البيانات منذ اقتراح الرفع. قارنوا من جديد واقترحوا الرفع مرة أخرى.',
  OUTGOING_STATE_UNDETERMINABLE: 'تعذّر التعرف على قاعدة البيانات، لذا لا يمكن رفع الإيقاف.',
};

export const outgoingAr: typeof outgoingEn = {
  tab: 'الأموال الصادرة',
  title: 'الأموال المرسلة عبر مزودي الدفع',
  intro:
    'أثناء الإيقاف لا تُرسل المبالغ المستردة ولا دفعات المستحقات عبر مزود الدفع. مدفوعات العملاء لا تتأثر.',
  held: 'موقوفة: لا يُرسل أي استرداد أو دفعة جديدة إلى المزود.',
  open: 'مفتوحة: تُرسل المبالغ المستردة والدفعات كالمعتاد.',
  banner: 'المبالغ المستردة والدفعات الصادرة موقوفة.',
  bannerLink: 'عرض السبب',
  causes: {
    DATABASE_IDENTITY_UNCONFIRMED: 'لم يؤكد أحد قاعدة البيانات هذه بعد.',
    DATABASE_IDENTITY_CHANGED:
      'قاعدة البيانات ليست التي جرى تأكيدها، وربما استُعيدت من نسخة احتياطية. قارنوا مع المزودين قبل رفع الإيقاف.',
    MANUAL_HOLD: 'وضع أحد الموظفين إيقافًا.',
    STATE_UNDETERMINABLE: 'تعذّرت قراءة الحالة، لذا يبقى الإيقاف قائمًا.',
  },
  currentDatabase: 'قاعدة البيانات الحالية',
  confirmedDatabase: 'قاعدة البيانات المؤكدة',
  refundsWaiting: 'استردادات تنتظر',
  payoutsWaiting: 'دفعات تنتظر',
  holdTitle: 'إيقاف الأموال الصادرة',
  holdHelp: 'يكفي شخص واحد. الطلبات التي أُرسلت بالفعل تكتمل وتُسجَّل.',
  reason: 'السبب (3 أحرف على الأقل)',
  holdSubmit: 'أوقف الآن',
  releaseTitle: 'رفع الإيقاف',
  releaseHelp: 'قارنوا أولًا تقارير المزود بالاستردادات والدفعات هنا، ثم يوافق شخص ثانٍ.',
  evidence: 'ما الذي قورن، ونطاق التواريخ، والنتيجة (20 حرفًا على الأقل)',
  propose: 'اقتراح رفع الإيقاف',
  pending: 'طلب رفع ينتظر شخصًا ثانيًا',
  proposedBy: 'اقترحه',
  approve: 'موافقة ورفع الإيقاف',
  note: 'سبب الرفض',
  reject: 'رفض',
  ownProposal: 'أنت من اقترح رفع الإيقاف. يجب أن يقرر شخص آخر.',
  noPermission: 'رفع الإيقاف يحتاج إلى صلاحية خاصة (المالية).',
  history: 'السجل',
  noHistory: 'لم يحدث أي إيقاف أو رفع بعد.',
  holdKind: { MANUAL: 'إيقاف يدوي', DATABASE_IDENTITY: 'قاعدة بيانات غير مؤكدة' },
  decision: { APPROVED: 'رُفع', REJECTED: 'مرفوض', SUPERSEDED: 'أُلغي' },
  waitingDecision: 'في الانتظار',
};
