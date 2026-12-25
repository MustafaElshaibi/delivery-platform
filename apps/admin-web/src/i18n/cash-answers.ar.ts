import type { cashAnswerErrorsEn, cashAnswersEn } from './cash-answers.en';

export const cashAnswersAr: typeof cashAnswersEn = {
  title: 'ردود العملاء على النقد',
  intro:
    'ما قاله العملاء عن النقد الذي سجّله المندوب. «دفعت مبلغًا آخر» و«ليست إكرامية» تنظر فيها المالية. تعليم الرد كمُراجَع لا يحرّك أي مال.',
  filterState: 'العرض',
  waiting: 'بانتظار المراجعة',
  reviewed: 'تمت مراجعتها',
  everything: 'كل الردود',
  filterAnswer: 'الرد',
  anyAnswer: 'أي رد',
  none: 'لا توجد ردود لعرضها.',
  answer: {
    CORRECT: 'المبلغ صحيح',
    TIP: 'الزيادة إكرامية',
    NOT_TIP: 'الزيادة ليست إكرامية',
    WRONG: 'دفع مبلغًا آخر',
  } as Record<string, string>,
  order: 'الطلب',
  courier: 'المندوب',
  due: 'المطلوب',
  recorded: 'ما سجّله المندوب',
  says: 'يقول العميل إنه دفع',
  tip: 'الإكرامية',
  custodyLabel: 'لمن النقد',
  note: 'ما الذي تم التحقق منه',
  markReviewed: 'تعليم كمُراجَع',
  reviewedBy: (name: string, note: string) => `راجعه ${name}: «${note}»`,
  more: 'عرض المزيد',
  tipSaid: 'قال العميل إن الزيادة إكرامية للمندوب. تحقق قبل ردّها إليه.',
  ownChange: {
    title: 'مال المندوب الخاص، كما صرّح به',
    hint: 'الفكة التي يقول المندوب إنه يحملها اليوم. ليست نقدًا للمنصة: لا تُحتسب ضمن ما يحمله ولا ضمن الحد ولا في الدفاتر.',
    declared: (amount: string, at: string) => `${amount}، صرّح به ${at}`,
    nothing: 'لم يصرّح بشيء اليوم.',
  },
};
export const cashAnswerErrorsAr: typeof cashAnswerErrorsEn = {
  CASH_ANSWER_ALREADY_REVIEWED: 'راجع شخص آخر هذا الرد من قبل.',
  CASH_ANSWER_NEEDS_NO_REVIEW: 'هذا الرد يوافق المبلغ المسجَّل.',
  CASH_ANSWER_NOT_FOUND: 'هذا الرد غير موجود.',
};
