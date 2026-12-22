import 'package:material_ui/material_ui.dart';

/// Text of the courier application (T-MOBILE-008) and the account area, Arabic first.
class CourierApplicationStrings {
  const CourierApplicationStrings._(this._v);

  factory CourierApplicationStrings.forLocale(Locale locale) =>
      CourierApplicationStrings._(locale.languageCode == 'en' ? _en : _ar);

  static CourierApplicationStrings of(BuildContext context) =>
      CourierApplicationStrings.forLocale(Localizations.localeOf(context));

  final Map<_C, String> _v;
  String _t(_C k) => _v[k]!;

  String get account => _t(_C.account);
  String get entry => _t(_C.entry);
  String get intro => _t(_C.intro);
  String get needs => _t(_C.needs);
  String get verifyFirst => _t(_C.verifyFirst);
  String get verifyNow => _t(_C.verifyNow);
  String get city => _t(_C.city);
  String get vehicle => _t(_C.vehicle);
  String get chooseCity => _t(_C.chooseCity);
  String get chooseVehicle => _t(_C.chooseVehicle);
  String get noCities => _t(_C.noCities);
  String get send => _t(_C.send);
  String get applyAgain => _t(_C.applyAgain);
  String get waitingTitle => _t(_C.waitingTitle);
  String get waitingBody => _t(_C.waitingBody);
  String get approvedTitle => _t(_C.approvedTitle);
  String get approvedBody => _t(_C.approvedBody);
  String get rejectedTitle => _t(_C.rejectedTitle);
  String get suspendedTitle => _t(_C.suspendedTitle);
  String get suspendedBody => _t(_C.suspendedBody);
  String get endedTitle => _t(_C.endedTitle);
  String get endedBody => _t(_C.endedBody);
  String get unknownStatus => _t(_C.unknownStatus);

  String reason(String text) => _t(_C.reasonTpl).replaceAll('{reason}', text);
  String employer(String name) => _t(_C.employerTpl).replaceAll('{name}', name);

  /// Message for an application refusal, or null to use the app's general message.
  String? forCode(String code) => switch (code) {
    'PHONE_NOT_VERIFIED' => verifyFirst,
    'CITY_NOT_FOUND' => _t(_C.errCity),
    'COURIER_APPLICATION_EXISTS' => _t(_C.errExists),
    _ => null,
  };
}

enum _C {
  account,
  entry,
  intro,
  needs,
  verifyFirst,
  verifyNow,
  city,
  vehicle,
  chooseCity,
  chooseVehicle,
  noCities,
  send,
  applyAgain,
  waitingTitle,
  waitingBody,
  approvedTitle,
  approvedBody,
  rejectedTitle,
  suspendedTitle,
  suspendedBody,
  endedTitle,
  endedBody,
  unknownStatus,
  reasonTpl,
  employerTpl,
  errCity,
  errExists,
}

const _ar = <_C, String>{
  _C.account: 'حسابي',
  _C.entry: 'كن مندوب توصيل',
  _C.intro: 'قدّم طلبًا لتوصيل الطلبات. يراجعه فريق العمليات ثم يقرر.',
  _C.needs:
      'تحتاج إلى رقم هاتف مؤكد، واختيار المدينة التي ستعمل فيها ونوع مركبتك.',
  _C.verifyFirst: 'أكّد رقم هاتفك قبل التقديم.',
  _C.verifyNow: 'تأكيد الرقم',
  _C.city: 'المدينة',
  _C.vehicle: 'المركبة',
  _C.chooseCity: 'اختر المدينة',
  _C.chooseVehicle: 'اختر المركبة',
  _C.noCities: 'لا توجد مدينة تستقبل طلبات المندوبين حاليًا.',
  _C.send: 'إرسال الطلب',
  _C.applyAgain: 'يمكنك التقديم من جديد.',
  _C.waitingTitle: 'طلبك قيد المراجعة',
  _C.waitingBody:
      'استلمنا طلبك. سيقرر فريق العمليات، ولا حاجة إلى إرساله مرة أخرى.',
  _C.approvedTitle: 'تم اعتمادك مندوبًا',
  _C.approvedBody: 'العمل يتم في تطبيق المندوب. ثبّته وسجّل الدخول بالحساب نفسه (رقم الهاتف وكلمة المرور).',
  _C.rejectedTitle: 'لم يُقبل طلبك',
  _C.suspendedTitle: 'حساب المندوب موقوف',
  _C.suspendedBody: 'تواصل مع الدعم إذا احتجت إلى المساعدة.',
  _C.endedTitle: 'انتهى عملك مندوبًا لدى المتجر',
  _C.endedBody: 'يمكنك التقديم من جديد مندوبًا للمنصة.',
  _C.unknownStatus: 'تواصل مع الدعم لمعرفة حالة طلبك.',
  _C.reasonTpl: 'السبب: {reason}',
  _C.employerTpl: 'مندوب لدى {name}',
  _C.errCity: 'هذه المدينة لم تعد متاحة. اختر مدينة أخرى.',
  _C.errExists: 'لديك طلب أو حساب مندوب بالفعل.',
};

const _en = <_C, String>{
  _C.account: 'My account',
  _C.entry: 'Become a courier',
  _C.intro:
      'Apply to deliver orders. Operations review the application and decide.',
  _C.needs: 'You need a verified phone number, the city you will work in and your vehicle.',
  _C.verifyFirst: 'Verify your phone number before applying.',
  _C.verifyNow: 'Verify my number',
  _C.city: 'City',
  _C.vehicle: 'Vehicle',
  _C.chooseCity: 'Choose a city',
  _C.chooseVehicle: 'Choose a vehicle',
  _C.noCities: 'No city is taking courier applications at the moment.',
  _C.send: 'Send application',
  _C.applyAgain: 'You can apply again.',
  _C.waitingTitle: 'Your application is being reviewed',
  _C.waitingBody: 'We have your application. Operations will decide; there is no need to send it again.',
  _C.approvedTitle: 'You are approved as a courier',
  _C.approvedBody: 'Work happens in the courier app. Install it and sign in with this same account (your phone number and password).',
  _C.rejectedTitle: 'Your application was not accepted',
  _C.suspendedTitle: 'Your courier account is suspended',
  _C.suspendedBody: 'Contact support if you need help.',
  _C.endedTitle: 'Your work for the store has ended',
  _C.endedBody: 'You can apply again as a platform courier.',
  _C.unknownStatus: 'Contact support to learn where your application stands.',
  _C.reasonTpl: 'Reason: {reason}',
  _C.employerTpl: 'Courier for {name}',
  _C.errCity: 'This city is no longer available. Choose another.',
  _C.errExists: 'You already have a courier application or profile.',
};
