import 'package:material_ui/material_ui.dart';

/// Text of the earnings statements screens (T-SETTLEMENT-004), Arabic first. Reached through
/// `AppStrings.of(context).statements`. Wording follows the merchant statements view.
class StatementStrings {
  const StatementStrings._(this._v);

  factory StatementStrings.forLocale(Locale locale) =>
      StatementStrings._(locale.languageCode == 'en' ? _en : _ar);

  final Map<_S, String> _v;
  String _t(_S k) => _v[k]!;

  String get entry => _t(_S.entry);
  String get title => _t(_S.title);
  String get none => _t(_S.none);
  String get intro => _t(_S.intro);
  String get loadMore => _t(_S.loadMore);
  String get firstStatement => _t(_S.firstStatement);
  String get platformOwes => _t(_S.platformOwes);
  String get courierOwes => _t(_S.courierOwes);
  String get even => _t(_S.even);
  String get broughtForward => _t(_S.broughtForward);
  String get periodNet => _t(_S.periodNet);
  String get paid => _t(_S.paid);
  String get stillPayable => _t(_S.stillPayable);
  String get lines => _t(_S.lines);
  String get noLines => _t(_S.noLines);
  String get payouts => _t(_S.payouts);
  String get noPayouts => _t(_S.noPayouts);
  String get destination => _t(_S.destination);
  String get sentAt => _t(_S.sentAt);
  String get order => _t(_S.order);
  String get moreLines => _t(_S.moreLines);
  String get rawMinor => _t(_S.rawMinor);
  String get notFound => _t(_S.notFound);

  /// "From … to …" of a statement period; the start is null for a first statement.
  String period(String? from, String to) =>
      from == null ? '${_t(_S.firstStatement)} → $to' : '$from → $to';

  String showing(int shown, int total) =>
      _t(_S.showingTpl)
          .replaceAll('{n}', '$shown')
          .replaceAll('{total}', '$total');

  /// The label of a statement status; an unknown value from a newer server reads neutrally.
  String status(String? code) => switch (code) {
    'APPROVED' => _t(_S.stApproved),
    'PAYOUT_PROCESSING' => _t(_S.stProcessing),
    'PAID' => _t(_S.stPaid),
    'PARTIALLY_PAID' => _t(_S.stPartlyPaid),
    'PAYOUT_FAILED' => _t(_S.stFailed),
    'PAYOUT_UNKNOWN' => _t(_S.stUnknown),
    'CARRIED_FORWARD' => _t(_S.stCarried),
    _ => _t(_S.stOther),
  };

  String payout(PayoutWording w) => switch (w) {
    PayoutWording.sent => _t(_S.pwSent),
    PayoutWording.paid => _t(_S.pwPaid),
    PayoutWording.failed => _t(_S.pwFailed),
    PayoutWording.returned => _t(_S.pwReturned),
    PayoutWording.beingConfirmed => _t(_S.pwConfirming),
  };

  String method(String? code) => switch (code) {
    'BANK_TRANSFER' => _t(_S.mBank),
    'CASH' => _t(_S.mCash),
    'PROVIDER' => _t(_S.mProvider),
    _ => _t(_S.mOther),
  };
}

/// How a payout reads to a courier. UNKNOWN is "being confirmed", never failed.
enum PayoutWording { sent, paid, failed, returned, beingConfirmed }

enum _S {
  entry,
  title,
  none,
  intro,
  loadMore,
  firstStatement,
  platformOwes,
  courierOwes,
  even,
  broughtForward,
  periodNet,
  paid,
  stillPayable,
  lines,
  noLines,
  payouts,
  noPayouts,
  destination,
  sentAt,
  order,
  moreLines,
  rawMinor,
  notFound,
  showingTpl,
  stApproved,
  stProcessing,
  stPaid,
  stPartlyPaid,
  stFailed,
  stUnknown,
  stCarried,
  stOther,
  pwSent,
  pwPaid,
  pwFailed,
  pwReturned,
  pwConfirming,
  mBank,
  mCash,
  mProvider,
  mOther,
}

const _ar = <_S, String>{
  _S.entry: 'كشوف الحساب',
  _S.title: 'كشوف أرباحي',
  _S.none: 'لا توجد كشوف حساب بعد. تظهر هنا الكشوف بعد اعتمادها.',
  _S.intro: 'كشوف الحساب المعتمدة، الأحدث أولًا.',
  _S.loadMore: 'عرض المزيد',
  _S.firstStatement: 'أول كشف',
  _S.platformOwes: 'المنصة مدينة لك',
  _S.courierOwes: 'أنت مدين للمنصة',
  _S.even: 'لا مستحقات في أي اتجاه',
  _S.broughtForward: 'مرحَّل من قبل',
  _S.periodNet: 'هذه الفترة',
  _S.paid: 'المدفوع',
  _S.stillPayable: 'المتبقي للدفع',
  _S.lines: 'البنود',
  _S.noLines: 'لا توجد بنود.',
  _S.payouts: 'الدفعات المرسلة',
  _S.noPayouts: 'لم تُرسل أي دفعة لهذا الكشف بعد.',
  _S.destination: 'إلى',
  _S.sentAt: 'أُرسلت',
  _S.order: 'الطلب',
  _S.moreLines: 'مزيد من البنود',
  _S.rawMinor: 'وحدات صغرى',
  _S.notFound: 'لم يعد هذا الكشف متاحًا.',
  _S.showingTpl: 'عرض {n} من {total} بندًا',
  _S.stApproved: 'معتمد',
  _S.stProcessing: 'الدفع جارٍ',
  _S.stPaid: 'مدفوع',
  _S.stPartlyPaid: 'مدفوع جزئيًا',
  _S.stFailed: 'فشلت الدفعة وستُعاد',
  _S.stUnknown: 'الدفعة قيد التأكيد',
  _S.stCarried: 'رُحّل إلى كشف لاحق',
  _S.stOther: 'قيد المعالجة',
  _S.pwSent: 'أُرسلت، بانتظار البنك',
  _S.pwPaid: 'مدفوعة',
  _S.pwFailed: 'فشلت وستُعاد المحاولة',
  _S.pwReturned: 'أعادها البنك؛ تُستحق مجددًا في الكشف التالي',
  _S.pwConfirming: 'قيد التأكيد',
  _S.mBank: 'تحويل بنكي',
  _S.mCash: 'نقدًا في مكتب',
  _S.mProvider: 'مزوّد دفع',
  _S.mOther: 'طريقة أخرى',
};

const _en = <_S, String>{
  _S.entry: 'Statements',
  _S.title: 'My earnings statements',
  _S.none: 'No statements yet. They appear here once approved.',
  _S.intro: 'Approved statements, newest first.',
  _S.loadMore: 'Show more',
  _S.firstStatement: 'First statement',
  _S.platformOwes: 'The platform owes you',
  _S.courierOwes: 'You owe the platform',
  _S.even: 'Nothing owed either way',
  _S.broughtForward: 'Brought forward',
  _S.periodNet: 'This period',
  _S.paid: 'Paid',
  _S.stillPayable: 'Still to be paid',
  _S.lines: 'Lines',
  _S.noLines: 'No lines.',
  _S.payouts: 'Payments sent',
  _S.noPayouts: 'No payment has been sent for this statement yet.',
  _S.destination: 'To',
  _S.sentAt: 'Sent',
  _S.order: 'Order',
  _S.moreLines: 'More lines',
  _S.rawMinor: 'minor units',
  _S.notFound: 'This statement is no longer available.',
  _S.showingTpl: 'Showing {n} of {total} lines',
  _S.stApproved: 'Approved',
  _S.stProcessing: 'Payment in progress',
  _S.stPaid: 'Paid',
  _S.stPartlyPaid: 'Partly paid',
  _S.stFailed: 'Payment failed, will be retried',
  _S.stUnknown: 'Payment being confirmed',
  _S.stCarried: 'Carried to a later statement',
  _S.stOther: 'Being processed',
  _S.pwSent: 'Sent, waiting for the bank',
  _S.pwPaid: 'Paid',
  _S.pwFailed: 'Failed; it will be tried again',
  _S.pwReturned: 'Returned by the bank; it is due again on the next statement',
  _S.pwConfirming: 'Being confirmed',
  _S.mBank: 'Bank transfer',
  _S.mCash: 'Cash at an office',
  _S.mProvider: 'Payment provider',
  _S.mOther: 'Other method',
};
