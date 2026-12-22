import 'package:material_ui/material_ui.dart';

/// Text of the nominations screen and of merchant couriers (T-DELIVERY-011), Arabic first.
/// Reached through `AppStrings.of(context).nominations`.
class NominationStrings {
  const NominationStrings._(this._v);

  factory NominationStrings.forLocale(Locale locale) =>
      NominationStrings._(locale.languageCode == 'en' ? _en : _ar);

  final Map<_N, String> _v;
  String _t(_N k) => _v[k]!;

  String get title => _t(_N.title);
  String get intro => _t(_N.intro);
  String get none => _t(_N.none);
  String get allBranches => _t(_N.allBranches);
  String get decline => _t(_N.decline);
  String get declineTitle => _t(_N.declineTitle);
  String get declineBody => _t(_N.declineBody);
  String get keep => _t(_N.keep);
  String get declined => _t(_N.declined);
  String get theStore => _t(_N.theStore);

  String branches(String names) =>
      _t(_N.branchesTpl).replaceAll('{names}', names);
  String vehicle(String name) => _t(_N.vehicleTpl).replaceAll('{name}', name);
  String answerBefore(String date) =>
      _t(_N.answerBeforeTpl).replaceAll('{date}', date);

  /// On the store leg the merchant pays its courier; the platform shows no pay amount.
  String paidBy(String merchant) =>
      _t(_N.paidByTpl).replaceAll('{merchant}', merchant);

  /// Cash collected on the store leg is the merchant's (D-012).
  String handCashTo(String merchant) =>
      _t(_N.handCashToTpl).replaceAll('{merchant}', merchant);

  /// Shown on the earnings and statements screens of a merchant courier.
  String notCounted(String merchant) =>
      _t(_N.notCountedTpl).replaceAll('{merchant}', merchant);

  /// Message for a nomination error code, or null when this file has none for it.
  String? forCode(String code) => switch (code) {
    'NOMINATION_NOT_FOUND' || 'NOMINATION_STATE_CONFLICT' => _t(_N.errGone),
    'NOMINATION_EXPIRED' => _t(_N.errExpired),
    'PHONE_NOT_VERIFIED' => _t(_N.errPhoneNotVerified),
    _ => null,
  };
}

enum _N {
  title,
  intro,
  none,
  allBranches,
  branchesTpl,
  vehicleTpl,
  answerBeforeTpl,
  decline,
  declineTitle,
  declineBody,
  keep,
  declined,
  theStore,
  paidByTpl,
  handCashToTpl,
  notCountedTpl,
  errGone,
  errExpired,
  errPhoneNotVerified,
}

const _ar = <_N, String>{
  _N.title: 'ترشيحات المتاجر',
  _N.intro: 'رشّح متجر رقم هاتفك مندوبًا له. لا يمكنك قبول الترشيح لأن لديك ملف مندوب بالفعل، ولكل شخص ملف واحد. يمكنك رفضه.',
  _N.none: 'لا توجد ترشيحات بانتظار ردّك.',
  _N.allBranches: 'كل الفروع',
  _N.branchesTpl: 'الفروع: {names}',
  _N.vehicleTpl: 'المركبة: {name}',
  _N.answerBeforeTpl: 'للرد قبل {date}',
  _N.decline: 'رفض',
  _N.declineTitle: 'رفض الترشيح؟',
  _N.declineBody: 'لن تستطيع قبوله بعد ذلك إلا إذا رشّحك المتجر من جديد.',
  _N.keep: 'تراجع',
  _N.declined: 'رفضت الترشيح.',
  _N.theStore: 'المتجر',
  _N.paidByTpl: 'أجرك يدفعه {merchant}',
  _N.handCashToTpl: 'سلّم النقد إلى {merchant}',
  _N.notCountedTpl:
      'توصيلاتك لصالح {merchant} لا تُحتسب هنا: المتجر يدفع أجرك ويستلم النقد.',
  _N.errGone: 'لم يعد هذا الترشيح متاحًا.',
  _N.errExpired: 'انتهت صلاحية هذا الترشيح. اطلب من المتجر ترشيحك من جديد.',
  _N.errPhoneNotVerified: 'وثّق رقم هاتفك أولًا ثم أعد المحاولة.',
};

const _en = <_N, String>{
  _N.title: 'Nominations from stores',
  _N.intro: 'A store nominated your phone number as its courier. You cannot accept it: you already have a courier profile, and a person has one at a time. You can decline it.',
  _N.none: 'No nomination is waiting for your answer.',
  _N.allBranches: 'All branches',
  _N.branchesTpl: 'Branches: {names}',
  _N.vehicleTpl: 'Vehicle: {name}',
  _N.answerBeforeTpl: 'Answer before {date}',
  _N.decline: 'Decline',
  _N.declineTitle: 'Decline the nomination?',
  _N.declineBody:
      'You cannot accept it afterwards unless the store nominates you again.',
  _N.keep: 'Keep it',
  _N.declined: 'You declined the nomination.',
  _N.theStore: 'the store',
  _N.paidByTpl: 'Paid by {merchant}',
  _N.handCashToTpl: 'Hand the cash to {merchant}',
  _N.notCountedTpl: 'Deliveries you make for {merchant} are not counted here: they pay you and receive the cash.',
  _N.errGone: 'This nomination is no longer available.',
  _N.errExpired:
      'This nomination has expired. Ask the store to nominate you again.',
  _N.errPhoneNotVerified: 'Verify your phone number first, then try again.',
};
