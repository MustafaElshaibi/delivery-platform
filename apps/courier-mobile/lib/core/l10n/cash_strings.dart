import 'package:material_ui/material_ui.dart';

/// Text of the "My cash" screen (T-SETTLEMENT-009), Arabic first. Reached through
/// `AppStrings.of(context).cash`.
class CashStrings {
  const CashStrings._(this._v);

  factory CashStrings.forLocale(Locale locale) =>
      CashStrings._(locale.languageCode == 'en' ? _en : _ar);

  final Map<_C, String> _v;
  String _t(_C k) => _v[k]!;

  String get title => _t(_C.title);
  String get entry => _t(_C.entry);
  String get waitingTitle => _t(_C.waitingTitle);
  String get held => _t(_C.held);
  String get openTitle => _t(_C.openTitle);
  String get noOpen => _t(_C.noOpen);
  String get shortagesTitle => _t(_C.shortagesTitle);
  String get shortage => _t(_C.shortage);
  String get historyTitle => _t(_C.historyTitle);
  String get noHistory => _t(_C.noHistory);
  String get loadMore => _t(_C.loadMore);
  String get confirm => _t(_C.confirm);
  String get wrong => _t(_C.wrong);
  String get wrongTitle => _t(_C.wrongTitle);
  String get claimed => _t(_C.claimed);
  String get note => _t(_C.note);
  String get send => _t(_C.send);
  String get sureTitle => _t(_C.sureTitle);
  String get sureYes => _t(_C.sureYes);
  String get back => _t(_C.back);
  String get badAmount => _t(_C.badAmount);
  String get sameAmount => _t(_C.sameAmount);
  String get noteRequired => _t(_C.noteRequired);
  String get confirmed => _t(_C.confirmed);
  String get waiting => _t(_C.waiting);
  String get reviewed => _t(_C.reviewed);
  String get theStore => _t(_C.theStore);

  String merchant(String store) =>
      _t(_C.merchantTpl).replaceAll('{store}', store);
  String order(String ref) => _t(_C.orderTpl).replaceAll('{ref}', ref);
  String receipt(String number) =>
      _t(_C.receiptTpl).replaceAll('{number}', number);
  String receivedBy(String name) =>
      _t(_C.receivedByTpl).replaceAll('{name}', name);
  String recorded(String amount) =>
      _t(_C.recordedTpl).replaceAll('{amount}', amount);
  String disputed(String amount) =>
      _t(_C.disputedTpl).replaceAll('{amount}', amount);
  String sure(String claimed, String recorded) =>
      _t(_C.sureTpl)
          .replaceAll('{claimed}', claimed)
          .replaceAll('{recorded}', recorded);
  String moreOrders(int shown, int all) =>
      _t(_C.moreTpl)
          .replaceAll('{shown}', '$shown')
          .replaceAll('{all}', '$all');

  String? forCode(String code) => switch (code) {
    'HAND_IN_ALREADY_ANSWERED' => _t(_C.errAnswered),
    'HAND_IN_NOT_FOUND' => _t(_C.errNotFound),
    'DISPUTE_AMOUNT_MATCHES' => _t(_C.sameAmount),
    _ => null,
  };
}

enum _C {
  title,
  entry,
  waitingTitle,
  held,
  openTitle,
  noOpen,
  shortagesTitle,
  shortage,
  historyTitle,
  noHistory,
  loadMore,
  confirm,
  wrong,
  wrongTitle,
  claimed,
  note,
  send,
  sureTitle,
  sureYes,
  back,
  badAmount,
  sameAmount,
  noteRequired,
  confirmed,
  waiting,
  reviewed,
  theStore,
  merchantTpl,
  orderTpl,
  receiptTpl,
  receivedByTpl,
  recordedTpl,
  disputedTpl,
  sureTpl,
  moreTpl,
  errAnswered,
  errNotFound,
}

const Map<_C, String> _ar = {
  _C.title: 'نقدي',
  _C.entry: 'نقدي وعمليات التسليم',
  _C.waitingTitle: 'أكّد المبلغ الذي سلّمته',
  _C.held: 'النقد الذي معك للمنصة',
  _C.openTitle: 'طلبات لم تسلّم نقدها',
  _C.noOpen: 'ليس معك نقد بانتظار التسليم.',
  _C.shortagesTitle: 'نقص قيد المراجعة',
  _C.shortage: 'مبلغ ناقص',
  _C.historyTitle: 'ما سلّمته سابقًا',
  _C.noHistory: 'لا توجد عمليات تسليم بعد.',
  _C.loadMore: 'عرض المزيد',
  _C.confirm: 'أؤكد المبلغ',
  _C.wrong: 'المبلغ غير صحيح',
  _C.wrongTitle: 'كم سلّمت فعلًا؟',
  _C.claimed: 'المبلغ الذي سلّمته',
  _C.note: 'اشرح ما حدث',
  _C.send: 'متابعة',
  _C.sureTitle: 'إرسال الاعتراض؟',
  _C.sureYes: 'أرسل الاعتراض',
  _C.back: 'رجوع',
  _C.badAmount: 'أدخل مبلغًا صحيحًا.',
  _C.sameAmount: 'هذا هو المبلغ المسجل. إن كان صحيحًا فأكّده.',
  _C.noteRequired: 'اكتب ثلاثة أحرف على الأقل.',
  _C.confirmed: 'أكدته',
  _C.waiting: 'بانتظار ردك',
  _C.reviewed: 'راجعت الإدارة اعتراضك',
  _C.theStore: 'المتجر',
  _C.merchantTpl: 'النقد الذي تحصّله ملك {store}: سلّمه للمتجر. لا يُحسب هنا.',
  _C.orderTpl: 'الطلب {ref}',
  _C.receiptTpl: 'الإيصال {number}',
  _C.receivedByTpl: 'استلمه: {name}',
  _C.recordedTpl: 'المبلغ المسجل: {amount}',
  _C.disputedTpl: 'اعترضت: قلت إنك سلّمت {amount}',
  _C.sureTpl: 'ستقول إنك سلّمت {claimed} وليس {recorded}. لا يمكنك تغيير ردك بعد إرساله.',
  _C.moreTpl: 'تُعرض أقدم {shown} من {all} طلبًا.',
  _C.errAnswered: 'سبق أن رددت على هذه العملية.',
  _C.errNotFound: 'عملية التسليم هذه غير موجودة.',
};

const Map<_C, String> _en = {
  _C.title: 'My cash',
  _C.entry: 'My cash and hand-ins',
  _C.waitingTitle: 'Confirm the cash you handed in',
  _C.held: 'Cash you hold for the platform',
  _C.openTitle: 'Orders not handed in',
  _C.noOpen: 'You have no cash waiting to be handed in.',
  _C.shortagesTitle: 'Shortages under review',
  _C.shortage: 'Amount short',
  _C.historyTitle: 'Your hand-ins',
  _C.noHistory: 'No hand-ins yet.',
  _C.loadMore: 'Show more',
  _C.confirm: 'Confirm the amount',
  _C.wrong: 'The amount is wrong',
  _C.wrongTitle: 'How much did you hand in?',
  _C.claimed: 'Amount you handed in',
  _C.note: 'What happened',
  _C.send: 'Continue',
  _C.sureTitle: 'Send the dispute?',
  _C.sureYes: 'Send the dispute',
  _C.back: 'Back',
  _C.badAmount: 'Enter a valid amount.',
  _C.sameAmount: 'That is the recorded amount. If it is right, confirm it.',
  _C.noteRequired: 'Write at least three characters.',
  _C.confirmed: 'You confirmed it',
  _C.waiting: 'Waiting for your answer',
  _C.reviewed: 'Your dispute was reviewed',
  _C.theStore: 'the store',
  _C.merchantTpl: 'The cash you collect belongs to {store}: hand it to them. It is not counted here.',
  _C.orderTpl: 'Order {ref}',
  _C.receiptTpl: 'Receipt {number}',
  _C.receivedByTpl: 'Received by {name}',
  _C.recordedTpl: 'Recorded amount: {amount}',
  _C.disputedTpl: 'Disputed: you say you handed in {amount}',
  _C.sureTpl: 'You will say you handed in {claimed}, not {recorded}. You cannot change your answer after sending it.',
  _C.moreTpl: 'Showing the oldest {shown} of {all} orders.',
  _C.errAnswered: 'You already answered this hand-in.',
  _C.errNotFound: 'This hand-in does not exist.',
};
