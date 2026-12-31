import '../../features/claims/claim_strings.dart';

import 'package:material_ui/material_ui.dart';

import 'cash_strings.dart';
import 'change_strings.dart';
import 'evidence_strings.dart';
import 'job_strings.dart';
import 'nomination_strings.dart';
import 'statement_strings.dart';

export 'cash_strings.dart' show CashStrings;
export 'change_strings.dart' show ChangeStrings;
export 'evidence_strings.dart' show EvidenceStrings;
export 'job_strings.dart' show JobStrings;
export 'nomination_strings.dart' show NominationStrings;
export 'statement_strings.dart' show PayoutWording, StatementStrings;

/// User-facing text of the courier app. Arabic is the default language (NFR-13); English is the
/// second. Every string the app shows lives here, so a screen never hard-codes text.
///
/// Hand-written like the customer app's; switch to `flutter gen-l10n` when translators need files.
class AppStrings {
  const AppStrings._(this._values, this.locale);

  final Map<_K, String> _values;
  final Locale locale;

  static const supportedLocales = [Locale('ar'), Locale('en')];
  static const delegate = _AppStringsDelegate();

  static AppStrings of(BuildContext context) =>
      Localizations.of<AppStrings>(context, AppStrings) ??
      forLocale(const Locale('ar'));

  static AppStrings forLocale(Locale locale) => locale.languageCode == 'en'
      ? const AppStrings._(_en, Locale('en'))
      : const AppStrings._(_ar, Locale('ar'));

  String _t(_K key) => _values[key]!;

  /// The courier's cash and hand-ins (T-SETTLEMENT-009).
  CashStrings get cash => CashStrings.forLocale(locale);

  /// Offer and delivery text (T-MOBILE-006).
  JobStrings get job => JobStrings.forLocale(locale);

  /// Change to bring and the courier's own change money (T-PAY-CASH-005).
  ChangeStrings get change => ChangeStrings.forLocale(locale);

  /// Photos of a failed delivery (T-DELIVERY-014).
  EvidenceStrings get evidence => EvidenceStrings.forLocale(locale);

  /// Earnings statements text (T-SETTLEMENT-004).
  StatementStrings get statements => StatementStrings.forLocale(locale);

  /// Merchant couriers and their nominations (T-DELIVERY-011).
  NominationStrings get nominations => NominationStrings.forLocale(locale);

  String get phone => _t(_K.phone);
  String get phoneHint => _t(_K.phoneHint);
  String get password => _t(_K.password);
  String get passwordRule => _t(_K.passwordRule);
  String get signIn => _t(_K.signIn);
  String get signInTitle => _t(_K.signInTitle);
  String get signInIntro => _t(_K.signInIntro);
  String get forgotPassword => _t(_K.forgotPassword);
  String get resetTitle => _t(_K.resetTitle);
  String get resetIntro => _t(_K.resetIntro);
  String get sendCode => _t(_K.sendCode);
  String get code => _t(_K.code);
  String get codeSent => _t(_K.codeSent);
  String get newPassword => _t(_K.newPassword);
  String get savePassword => _t(_K.savePassword);
  String get passwordChanged => _t(_K.passwordChanged);
  String get signOut => _t(_K.signOut);
  String get notifications => _t(_K.notifications);
  String get markAllRead => _t(_K.markAllRead);
  String get noNotifications => _t(_K.noNotifications);

  /// The text of a notification type (ADR-0015); null for a type this version does not know,
  /// which the list then skips.
  String? notificationText(String type) => switch (type) {
    'DELIVERY_ASSIGNED' => _t(_K.ntDeliveryAssigned),
    'DELIVERY_HANDOVER_CONFIRMED' => _t(_K.ntHandoverConfirmed),
    'DELIVERY_CANCELLED' => _t(_K.ntDeliveryCancelled),
    'CASH_HAND_IN_TO_CONFIRM' => cash.waitingTitle,
    'DELIVERY_CUSTOMER_MESSAGE' => _t(_K.ntCustomerMessage),
    'ITEM_CLAIM_TO_ANSWER' => ClaimStrings.of(
      locale.languageCode,
    ).notifyToAnswer,
    'SUPPORT_TICKET_REPLIED' => _t(_K.ntSupportReplied),
    'SUPPORT_TICKET_RESOLVED' => _t(_K.ntSupportResolved),
    'ACCOUNT_CONTACT_CHANGED' => _t(_K.ntContactChanged),
    'ACCOUNT_MFA_RESET' => _t(_K.ntMfaReset),
    'ACCOUNT_MFA_ENABLED' => _t(_K.ntMfaEnabled),
    'ACCOUNT_MFA_DISABLED' => _t(_K.ntMfaDisabled),
    'ACCOUNT_RECOVERY_CODES_REPLACED' => _t(_K.ntRecoveryCodes),
    _ => null,
  };
  String get navWork => _t(_K.navWork);
  String get navAccount => _t(_K.navAccount);

  /// Next to the logo, so the courier app is told apart from the customer app at a glance.
  String get courierTag => _t(_K.courierTag);
  String get retry => _t(_K.retry);
  String get loadFailed => _t(_K.loadFailed);
  String get required => _t(_K.required);
  String get codeFormat => _t(_K.codeFormat);
  String get mfaNotSupported => _t(_K.mfaNotSupported);
  String get sessionEndedNotice => _t(_K.sessionEndedNotice);
  String get online => _t(_K.online);
  String get offline => _t(_K.offline);
  String get goOnline => _t(_K.goOnline);
  String get goOffline => _t(_K.goOffline);
  String get onlineHint => _t(_K.onlineHint);
  String get offlineHint => _t(_K.offlineHint);
  String get keepAppOpen => _t(_K.keepAppOpen);
  String get locationShared => _t(_K.locationShared);
  String get locationNotYet => _t(_K.locationNotYet);
  String get locationProblem => _t(_K.locationProblem);
  String get statusApproved => _t(_K.statusApproved);
  String get statusApplied => _t(_K.statusApplied);
  String get statusRejected => _t(_K.statusRejected);
  String get statusSuspended => _t(_K.statusSuspended);
  String get vehicleMotorcycle => _t(_K.vehicleMotorcycle);
  String get vehicleCar => _t(_K.vehicleCar);
  String get vehicleBicycle => _t(_K.vehicleBicycle);
  String get vehicleOnFoot => _t(_K.vehicleOnFoot);
  String get locServicesOff => _t(_K.locServicesOff);
  String get locDenied => _t(_K.locDenied);
  String get locDeniedForever => _t(_K.locDeniedForever);
  String get locUnavailable => _t(_K.locUnavailable);
  String get errOffline => _t(_K.errOffline);
  String get errSessionEnded => _t(_K.errSessionEnded);

  String lastShared(String time) =>
      _t(_K.lastSharedTpl).replaceAll('{time}', time);
  String welcome(String name) => _t(_K.welcomeTpl).replaceAll('{name}', name);

  String errGeneric(String? requestId) => requestId == null
      ? _t(_K.errGeneric)
      : '${_t(_K.errGeneric)} (${_t(_K.reference)}: $requestId)';

  /// Message for a stable API error code, or null when the app has none for it.
  String? forCode(String code) => switch (code) {
    'INVALID_CREDENTIALS' => _t(_K.errInvalidCredentials),
    'ACCOUNT_SUSPENDED' => _t(_K.errSuspended),
    // The COURIER role exists only while the courier is approved (D-022).
    'CLIENT_NOT_ALLOWED' => _t(_K.errNotCourier),
    'COURIER_NOT_APPROVED' => _t(_K.errNotApproved),
    'COURIER_NOT_FOUND' => _t(_K.errNotCourier),
    'COURIER_NOT_ON_DUTY' => _t(_K.errNotOnDuty),
    'COURIER_HAS_ACTIVE_DELIVERY' => _t(_K.errActiveDelivery),
    'INVALID_LOCATION_TIME' => _t(_K.errLocationTime),
    'WEAK_PASSWORD' => _t(_K.errWeakPassword),
    'INVALID_PHONE' => _t(_K.errInvalidPhone),
    'VALIDATION_FAILED' => _t(_K.errValidation),
    'RATE_LIMITED' => _t(_K.errRateLimited),
    'OTP_RESEND_TOO_SOON' => _t(_K.errResendTooSoon),
    'OTP_LIMIT_REACHED' => _t(_K.errOtpLimit),
    'VERIFICATION_FAILED' => _t(_K.errVerificationFailed),
    'SETTLEMENT_STATEMENT_NOT_FOUND' => statements.notFound,
    _ =>
      nominations.forCode(code) ??
          job.forCode(code) ??
          evidence.forCode(code) ??
          change.forCode(code),
  };
}

enum _K {
  navWork,
  navAccount,
  courierTag,
  notifications,
  markAllRead,
  noNotifications,
  ntDeliveryAssigned,
  ntHandoverConfirmed,
  ntDeliveryCancelled,
  ntCustomerMessage,
  ntSupportReplied,
  ntSupportResolved,
  ntContactChanged,
  ntMfaReset,
  ntMfaEnabled,
  ntMfaDisabled,
  ntRecoveryCodes,
  phone,
  phoneHint,
  password,
  passwordRule,
  signIn,
  signInTitle,
  signInIntro,
  forgotPassword,
  resetTitle,
  resetIntro,
  sendCode,
  code,
  codeSent,
  newPassword,
  savePassword,
  passwordChanged,
  signOut,
  retry,
  loadFailed,
  required,
  codeFormat,
  mfaNotSupported,
  sessionEndedNotice,
  online,
  offline,
  goOnline,
  goOffline,
  onlineHint,
  offlineHint,
  keepAppOpen,
  locationShared,
  locationNotYet,
  locationProblem,
  statusApproved,
  statusApplied,
  statusRejected,
  statusSuspended,
  vehicleMotorcycle,
  vehicleCar,
  vehicleBicycle,
  vehicleOnFoot,
  locServicesOff,
  locDenied,
  locDeniedForever,
  locUnavailable,
  lastSharedTpl,
  welcomeTpl,
  errInvalidCredentials,
  errSuspended,
  errNotCourier,
  errNotApproved,
  errNotOnDuty,
  errActiveDelivery,
  errLocationTime,
  errWeakPassword,
  errInvalidPhone,
  errValidation,
  errRateLimited,
  errResendTooSoon,
  errOtpLimit,
  errVerificationFailed,
  errOffline,
  errSessionEnded,
  errGeneric,
  reference,
}

const _ar = <_K, String>{
  _K.navWork: 'العمل',
  _K.navAccount: 'حسابي',
  _K.courierTag: 'المندوب',
  _K.notifications: 'الإشعارات',
  _K.markAllRead: 'تحديد الكل كمقروء',
  _K.noNotifications: 'لا توجد إشعارات بعد.',
  _K.ntDeliveryAssigned: 'عيّنت لك العمليات توصيلًا.',
  _K.ntHandoverConfirmed: 'أكّد الدعم التسليم. سجّل النقد المحصَّل.',
  _K.ntDeliveryCancelled: 'أُلغي الطلب الذي كنت تتولاه. لا تذهب لاستلامه.',
  _K.ntCustomerMessage: 'كتب لك العميل رسالة.',
  _K.ntSupportReplied: 'ردّ الدعم على طلبك.',
  _K.ntSupportResolved: 'حلّ الدعم طلبك.',
  _K.ntContactChanged:
      'تم تغيير رقم الهاتف أو البريد في حسابك. إن لم تكن أنت فتواصل مع الدعم.',
  _K.ntMfaReset: 'أزال الدعم خطوة التحقق الثانية من حسابك.',
  _K.ntMfaEnabled: 'أضيفت خطوة تحقق ثانية إلى حسابك.',
  _K.ntMfaDisabled: 'أوقفت خطوة التحقق الثانية في حسابك.',
  _K.ntRecoveryCodes: 'استُبدلت رموز الاسترداد لحسابك.',
  _K.phone: 'رقم الجوال',
  _K.phoneHint: '77x xxx xxx',
  _K.password: 'كلمة المرور',
  _K.passwordRule: '10 أحرف على الأقل',
  _K.signIn: 'تسجيل الدخول',
  _K.signInTitle: 'دخول المندوب',
  _K.signInIntro: 'للمندوبين المعتمدين فقط.',
  _K.forgotPassword: 'نسيت كلمة المرور؟',
  _K.resetTitle: 'استعادة كلمة المرور',
  _K.resetIntro: 'أدخل رقم جوالك وسنرسل لك رمزًا إن كان مسجلًا.',
  _K.sendCode: 'إرسال الرمز',
  _K.code: 'رمز التحقق',
  _K.codeSent: 'أرسلنا رمزًا إلى جوالك.',
  _K.newPassword: 'كلمة المرور الجديدة',
  _K.savePassword: 'حفظ كلمة المرور',
  _K.passwordChanged: 'تم تغيير كلمة المرور. سجّل الدخول بها.',
  _K.signOut: 'تسجيل الخروج',
  _K.retry: 'إعادة المحاولة',
  _K.loadFailed: 'تعذّر تحميل حسابك.',
  _K.required: 'هذا الحقل مطلوب',
  _K.codeFormat: 'الرمز 6 أرقام',
  _K.mfaNotSupported:
      'هذا الحساب يتطلب تحققًا إضافيًا ولا يمكن استخدامه في هذا التطبيق.',
  _K.sessionEndedNotice:
      'انتهت جلستك. ربما تغيّرت حالة حسابك؛ سجّل الدخول مجددًا.',
  _K.online: 'متصل',
  _K.offline: 'غير متصل',
  _K.goOnline: 'ابدأ العمل',
  _K.goOffline: 'إنهاء العمل',
  _K.onlineHint: 'أنت متصل وتظهر للطلبات القريبة.',
  _K.offlineHint: 'ابدأ العمل لتستقبل طلبات التوصيل.',
  _K.keepAppOpen:
      'أبقِ التطبيق مفتوحًا: إغلاقه يوقف مشاركة موقعك ولن تصلك طلبات.',
  _K.locationShared: 'تتم مشاركة موقعك',
  _K.locationNotYet: 'لم يُرسل موقعك بعد',
  _K.locationProblem: 'تعذّر إرسال موقعك. سنحاول مجددًا.',
  _K.statusApproved: 'معتمد',
  _K.statusApplied: 'طلبك قيد المراجعة',
  _K.statusRejected: 'رُفض طلبك',
  _K.statusSuspended: 'حسابك موقوف',
  _K.vehicleMotorcycle: 'دراجة نارية',
  _K.vehicleCar: 'سيارة',
  _K.vehicleBicycle: 'دراجة',
  _K.vehicleOnFoot: 'سيرًا على الأقدام',
  _K.locServicesOff: 'خدمة الموقع متوقفة. فعّلها لتبدأ العمل.',
  _K.locDenied: 'يحتاج التطبيق إلى موقعك لتبدأ العمل.',
  _K.locDeniedForever: 'الوصول إلى الموقع مرفوض. فعّله من إعدادات التطبيق.',
  _K.locUnavailable: 'تعذّر تحديد موقعك. حاول مجددًا.',
  _K.lastSharedTpl: 'آخر إرسال: {time}',
  _K.welcomeTpl: 'أهلًا {name}',
  _K.errInvalidCredentials: 'رقم الجوال أو كلمة المرور غير صحيحة.',
  _K.errSuspended: 'هذا الحساب موقوف. تواصل مع الدعم.',
  _K.errNotCourier:
      'هذا الحساب ليس مندوبًا معتمدًا بعد. يُفعَّل الدخول بعد اعتماد طلبك.',
  _K.errNotApproved: 'حسابك غير معتمد حاليًا، لا يمكنك بدء العمل.',
  _K.errNotOnDuty: 'لست في وضع العمل الآن.',
  _K.errActiveDelivery: 'لديك توصيل جارٍ.',
  _K.errLocationTime: 'وقت جهازك غير مضبوط. اضبط التاريخ والوقت تلقائيًا.',
  _K.errWeakPassword:
      'كلمة المرور ضعيفة. اختر كلمة أطول ولا تحتوي على رقم جوالك.',
  _K.errInvalidPhone: 'رقم الجوال غير صحيح.',
  _K.errValidation: 'تحقق من البيانات المدخلة.',
  _K.errRateLimited: 'محاولات كثيرة. انتظر قليلًا ثم حاول مجددًا.',
  _K.errResendTooSoon: 'انتظر قليلًا قبل طلب رمز جديد.',
  _K.errOtpLimit: 'تجاوزت عدد الرموز المسموح. حاول لاحقًا.',
  _K.errVerificationFailed: 'الرمز غير صحيح أو منتهي الصلاحية.',
  _K.errOffline: 'لا يوجد اتصال بالإنترنت. تحقق من اتصالك ثم حاول مجددًا.',
  _K.errSessionEnded: 'انتهت الجلسة. سجّل الدخول مجددًا.',
  _K.errGeneric: 'حدث خطأ غير متوقع.',
  _K.reference: 'المرجع',
};

const _en = <_K, String>{
  _K.navWork: 'Work',
  _K.navAccount: 'Account',
  _K.courierTag: 'Courier',
  _K.notifications: 'Notifications',
  _K.markAllRead: 'Mark all as read',
  _K.noNotifications: 'No notifications yet.',
  _K.ntDeliveryAssigned: 'Operations assigned you a delivery.',
  _K.ntHandoverConfirmed:
      'Support confirmed the handover. Record the cash you collected.',
  _K.ntDeliveryCancelled:
      'The order you were handling was cancelled. Do not pick it up.',
  _K.ntCustomerMessage: 'The customer wrote to you.',
  _K.ntSupportReplied: 'Support replied to your ticket.',
  _K.ntSupportResolved: 'Support resolved your ticket.',
  _K.ntContactChanged: 'The phone number or email of your account was changed. If this was not you, contact support.',
  _K.ntMfaReset: 'Support removed the second sign-in step of your account.',
  _K.ntMfaEnabled: 'A second sign-in step was added to your account.',
  _K.ntMfaDisabled: 'The second sign-in step of your account was turned off.',
  _K.ntRecoveryCodes: 'The recovery codes of your account were replaced.',
  _K.phone: 'Mobile number',
  _K.phoneHint: '77x xxx xxx',
  _K.password: 'Password',
  _K.passwordRule: 'At least 10 characters',
  _K.signIn: 'Sign in',
  _K.signInTitle: 'Courier sign-in',
  _K.signInIntro: 'For approved couriers only.',
  _K.forgotPassword: 'Forgot your password?',
  _K.resetTitle: 'Reset password',
  _K.resetIntro:
      'Enter your mobile number and we will send a code if it is registered.',
  _K.sendCode: 'Send code',
  _K.code: 'Verification code',
  _K.codeSent: 'We sent a code to your phone.',
  _K.newPassword: 'New password',
  _K.savePassword: 'Save password',
  _K.passwordChanged: 'Password changed. Sign in with it.',
  _K.signOut: 'Sign out',
  _K.retry: 'Try again',
  _K.loadFailed: 'Your account could not be loaded.',
  _K.required: 'Required',
  _K.codeFormat: 'The code has 6 digits',
  _K.mfaNotSupported:
      'This account needs extra verification and cannot use this app.',
  _K.sessionEndedNotice: 'Your session ended. Your account status may have changed; sign in again.',
  _K.online: 'Online',
  _K.offline: 'Offline',
  _K.goOnline: 'Go online',
  _K.goOffline: 'Go offline',
  _K.onlineHint: 'You are online and visible to nearby deliveries.',
  _K.offlineHint: 'Go online to receive delivery offers.',
  _K.keepAppOpen: 'Keep the app open: closing it stops sharing your location and you will get no offers.',
  _K.locationShared: 'Sharing your location',
  _K.locationNotYet: 'Location not sent yet',
  _K.locationProblem: 'Your location could not be sent. Trying again.',
  _K.statusApproved: 'Approved',
  _K.statusApplied: 'Your application is being reviewed',
  _K.statusRejected: 'Your application was rejected',
  _K.statusSuspended: 'Your account is suspended',
  _K.vehicleMotorcycle: 'Motorcycle',
  _K.vehicleCar: 'Car',
  _K.vehicleBicycle: 'Bicycle',
  _K.vehicleOnFoot: 'On foot',
  _K.locServicesOff: 'Location is turned off. Turn it on to go online.',
  _K.locDenied: 'The app needs your location before you can go online.',
  _K.locDeniedForever:
      'Location access is blocked. Allow it in the app settings.',
  _K.locUnavailable: 'Your location could not be found. Try again.',
  _K.lastSharedTpl: 'Last sent: {time}',
  _K.welcomeTpl: 'Hello {name}',
  _K.errInvalidCredentials: 'The mobile number or password is not correct.',
  _K.errSuspended: 'This account is suspended. Contact support.',
  _K.errNotCourier: 'This account is not an approved courier yet. Sign-in opens once your application is approved.',
  _K.errNotApproved:
      'Your account is not approved right now, so you cannot go online.',
  _K.errNotOnDuty: 'You are not on duty right now.',
  _K.errActiveDelivery: 'You have a delivery in progress.',
  _K.errLocationTime:
      'Your phone clock is wrong. Set the date and time to automatic.',
  _K.errWeakPassword: 'This password is too weak. Choose a longer one without your phone number.',
  _K.errInvalidPhone: 'The mobile number is not valid.',
  _K.errValidation: 'Check what you entered.',
  _K.errRateLimited: 'Too many attempts. Wait a moment and try again.',
  _K.errResendTooSoon: 'Wait a moment before asking for a new code.',
  _K.errOtpLimit: 'You have asked for too many codes. Try again later.',
  _K.errVerificationFailed: 'The code is wrong or has expired.',
  _K.errOffline: 'No internet connection. Check it and try again.',
  _K.errSessionEnded: 'Your session ended. Sign in again.',
  _K.errGeneric: 'Something went wrong.',
  _K.reference: 'reference',
};

class _AppStringsDelegate extends LocalizationsDelegate<AppStrings> {
  const _AppStringsDelegate();

  @override
  bool isSupported(Locale locale) => ['ar', 'en'].contains(locale.languageCode);

  @override
  Future<AppStrings> load(Locale locale) async => AppStrings.forLocale(locale);

  @override
  bool shouldReload(_AppStringsDelegate old) => false;
}
