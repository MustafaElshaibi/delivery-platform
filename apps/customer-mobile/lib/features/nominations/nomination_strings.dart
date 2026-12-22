import 'package:material_ui/material_ui.dart';

/// Text of the store courier nominations (T-DELIVERY-011), Arabic first. Kept with the feature;
/// the rest of the app's text is in `core/l10n`.
class NominationStrings {
  const NominationStrings._(this._v);

  factory NominationStrings.forLocale(Locale locale) =>
      NominationStrings._(locale.languageCode == 'en' ? _en : _ar);

  static NominationStrings of(BuildContext context) =>
      NominationStrings.forLocale(Localizations.localeOf(context));

  final Map<_N, String> _v;
  String _t(_N k) => _v[k]!;

  String get title => _t(_N.title);
  String get entry => _t(_N.entry);
  String get intro => _t(_N.intro);
  String get none => _t(_N.none);
  String get allBranches => _t(_N.allBranches);
  String get accept => _t(_N.accept);
  String get decline => _t(_N.decline);
  String get declineTitle => _t(_N.declineTitle);
  String get declineBody => _t(_N.declineBody);
  String get keep => _t(_N.keep);
  String get declined => _t(_N.declined);

  String branches(String names) =>
      _t(_N.branchesTpl).replaceAll('{names}', names);
  String vehicle(String name) => _t(_N.vehicleTpl).replaceAll('{name}', name);
  String answerBefore(String date) =>
      _t(_N.answerBeforeTpl).replaceAll('{date}', date);
  String accepted(String merchant) =>
      _t(_N.acceptedTpl).replaceAll('{merchant}', merchant);

  /// The name of a vehicle code from the API; an unknown code is shown as it is.
  String vehicleName(String code) => switch (code) {
    'MOTORCYCLE' => _t(_N.motorcycle),
    'CAR' => _t(_N.car),
    'BICYCLE' => _t(_N.bicycle),
    'ON_FOOT' => _t(_N.onFoot),
    _ => code,
  };

  /// Message for a nomination refusal, or null to use the app's general message.
  String? forCode(String code) => switch (code) {
    'NOMINATION_NOT_FOUND' || 'NOMINATION_STATE_CONFLICT' => _t(_N.errGone),
    'NOMINATION_EXPIRED' => _t(_N.errExpired),
    'COURIER_APPLICATION_EXISTS' => _t(_N.errApplicationExists),
    'MERCHANT_NOT_ACTIVE' => _t(_N.errMerchantInactive),
    _ => null,
  };
}

enum _N {
  title,
  entry,
  intro,
  none,
  allBranches,
  branchesTpl,
  vehicleTpl,
  answerBeforeTpl,
  accept,
  decline,
  declineTitle,
  declineBody,
  keep,
  acceptedTpl,
  declined,
  motorcycle,
  car,
  bicycle,
  onFoot,
  errGone,
  errExpired,
  errApplicationExists,
  errMerchantInactive,
}

const _ar = <_N, String>{
  _N.title: 'ترشيحات المتاجر',
  _N.entry: 'متجر ينتظر ردّك على ترشيحك مندوبًا له',
  _N.intro: 'رشّحك متجر مندوبًا له. إذا قبلت، يجب أن يعتمدك فريق العمليات، ثم تسجّل الدخول في تطبيق المندوب برقم الهاتف نفسه.',
  _N.none: 'لا توجد ترشيحات بانتظار ردّك.',
  _N.allBranches: 'كل الفروع',
  _N.branchesTpl: 'الفروع: {names}',
  _N.vehicleTpl: 'المركبة: {name}',
  _N.answerBeforeTpl: 'للرد قبل {date}',
  _N.accept: 'قبول',
  _N.decline: 'رفض',
  _N.declineTitle: 'رفض الترشيح؟',
  _N.declineBody: 'لن تستطيع قبوله بعد ذلك إلا إذا رشّحك المتجر من جديد.',
  _N.keep: 'تراجع',
  _N.acceptedTpl: 'قبلت ترشيح {merchant}. يجب أن يعتمدك فريق العمليات أولًا، ثم سجّل الدخول في تطبيق المندوب برقم الهاتف نفسه.',
  _N.declined: 'رفضت الترشيح.',
  _N.motorcycle: 'دراجة نارية',
  _N.car: 'سيارة',
  _N.bicycle: 'دراجة هوائية',
  _N.onFoot: 'سيرًا على الأقدام',
  _N.errGone: 'لم يعد هذا الترشيح متاحًا.',
  _N.errExpired: 'انتهت صلاحية هذا الترشيح. اطلب من المتجر ترشيحك من جديد.',
  _N.errApplicationExists:
      'لديك حساب أو طلب مندوب بالفعل. تواصل مع فريق العمليات.',
  _N.errMerchantInactive: 'هذا المتجر غير مفعّل حاليًا.',
};

const _en = <_N, String>{
  _N.title: 'Nominations from stores',
  _N.entry: 'A store is waiting for your answer to be its courier',
  _N.intro: 'A store nominated you as its courier. If you accept, Operations must approve you, and then you sign in to the courier app with the same phone number.',
  _N.none: 'No nomination is waiting for your answer.',
  _N.allBranches: 'All branches',
  _N.branchesTpl: 'Branches: {names}',
  _N.vehicleTpl: 'Vehicle: {name}',
  _N.answerBeforeTpl: 'Answer before {date}',
  _N.accept: 'Accept',
  _N.decline: 'Decline',
  _N.declineTitle: 'Decline the nomination?',
  _N.declineBody:
      'You cannot accept it afterwards unless the store nominates you again.',
  _N.keep: 'Keep it',
  _N.acceptedTpl: 'You accepted {merchant}. Operations must approve you first; then sign in to the courier app with the same phone number.',
  _N.declined: 'You declined the nomination.',
  _N.motorcycle: 'Motorcycle',
  _N.car: 'Car',
  _N.bicycle: 'Bicycle',
  _N.onFoot: 'On foot',
  _N.errGone: 'This nomination is no longer available.',
  _N.errExpired:
      'This nomination has expired. Ask the store to nominate you again.',
  _N.errApplicationExists:
      'You already have a courier account or application. Contact Operations.',
  _N.errMerchantInactive: 'This store is not active at the moment.',
};
