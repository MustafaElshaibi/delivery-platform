import 'package:material_ui/material_ui.dart';

/// User-facing text of the customer app. Arabic is the default language (NFR-13); English is
/// the second. Every string the app shows lives here, so a screen never hard-codes text.
///
/// Hand-written instead of generated ARB files while the app has a few dozen strings; switch to
/// `flutter gen-l10n` when translators need files.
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

  String get appTitle => _t(_K.appTitle);
  String get phone => _t(_K.phone);
  String get phoneHint => _t(_K.phoneHint);
  String get password => _t(_K.password);
  String get passwordRule => _t(_K.passwordRule);
  String get name => _t(_K.name);
  String get signIn => _t(_K.signIn);
  String get signInTitle => _t(_K.signInTitle);
  String get noAccount => _t(_K.noAccount);
  String get register => _t(_K.register);
  String get registerTitle => _t(_K.registerTitle);
  String get haveAccount => _t(_K.haveAccount);
  String get forgotPassword => _t(_K.forgotPassword);
  String get resetTitle => _t(_K.resetTitle);
  String get resetIntro => _t(_K.resetIntro);
  String get sendCode => _t(_K.sendCode);
  String get resendCode => _t(_K.resendCode);
  String get code => _t(_K.code);
  String get codeSent => _t(_K.codeSent);
  String get newPassword => _t(_K.newPassword);
  String get savePassword => _t(_K.savePassword);
  String get passwordChanged => _t(_K.passwordChanged);
  String get verifyTitle => _t(_K.verifyTitle);
  String get verifyIntro => _t(_K.verifyIntro);
  String get verifyNoCodeYet => _t(_K.verifyNoCodeYet);
  String get confirm => _t(_K.confirm);
  String get signOut => _t(_K.signOut);
  String get retry => _t(_K.retry);
  String get loadFailed => _t(_K.loadFailed);
  String get homeComingSoon => _t(_K.homeComingSoon);
  String get required => _t(_K.required);
  String get codeFormat => _t(_K.codeFormat);
  String get mfaNotSupported => _t(_K.mfaNotSupported);
  String welcome(String name) => _t(_K.welcome).replaceAll('{name}', name);

  String get later => _t(_K.later);
  String get verifyBanner => _t(_K.verifyBanner);
  String get verifyNow => _t(_K.verifyNow);

  /// Message for a stable API error code, or null when the app has none for it.
  String? forCode(String code) => switch (code) {
    'INVALID_CREDENTIALS' => _t(_K.errInvalidCredentials),
    'ACCOUNT_SUSPENDED' => _t(_K.errSuspended),
    'CLIENT_NOT_ALLOWED' => _t(_K.errClientNotAllowed),
    'IDENTIFIER_UNAVAILABLE' => _t(_K.errPhoneTaken),
    'WEAK_PASSWORD' => _t(_K.errWeakPassword),
    'INVALID_PHONE' => _t(_K.errInvalidPhone),
    'VALIDATION_FAILED' => _t(_K.errValidation),
    'RATE_LIMITED' => _t(_K.errRateLimited),
    'OTP_RESEND_TOO_SOON' => _t(_K.errResendTooSoon),
    'OTP_LIMIT_REACHED' => _t(_K.errOtpLimit),
    'VERIFICATION_FAILED' => _t(_K.errVerificationFailed),
    _ => null,
  };

  String get errOffline => _t(_K.errOffline);
  String get errSessionEnded => _t(_K.errSessionEnded);
  String errGeneric(String? requestId) => requestId == null
      ? _t(_K.errGeneric)
      : '${_t(_K.errGeneric)} (${_t(_K.reference)}: $requestId)';
}

enum _K {
  appTitle,
  phone,
  phoneHint,
  password,
  passwordRule,
  name,
  signIn,
  signInTitle,
  noAccount,
  register,
  registerTitle,
  haveAccount,
  forgotPassword,
  resetTitle,
  resetIntro,
  sendCode,
  resendCode,
  code,
  codeSent,
  newPassword,
  savePassword,
  passwordChanged,
  verifyTitle,
  verifyIntro,
  verifyNoCodeYet,
  confirm,
  signOut,
  retry,
  loadFailed,
  homeComingSoon,
  required,
  codeFormat,
  mfaNotSupported,
  welcome,
  errInvalidCredentials,
  errSuspended,
  errClientNotAllowed,
  errPhoneTaken,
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
  later,
  verifyBanner,
  verifyNow,
  reference,
}

const _ar = <_K, String>{
  _K.appTitle: 'توصيل',
  _K.phone: 'رقم الجوال',
  _K.phoneHint: '77x xxx xxx',
  _K.password: 'كلمة المرور',
  _K.passwordRule: '10 أحرف على الأقل',
  _K.name: 'الاسم',
  _K.signIn: 'تسجيل الدخول',
  _K.signInTitle: 'مرحبًا بعودتك',
  _K.noAccount: 'ليس لديك حساب؟ أنشئ حسابًا',
  _K.register: 'إنشاء الحساب',
  _K.registerTitle: 'حساب جديد',
  _K.haveAccount: 'لديك حساب؟ سجّل الدخول',
  _K.forgotPassword: 'نسيت كلمة المرور؟',
  _K.resetTitle: 'استعادة كلمة المرور',
  _K.resetIntro: 'أدخل رقم جوالك وسنرسل لك رمزًا إن كان مسجلًا.',
  _K.sendCode: 'إرسال الرمز',
  _K.resendCode: 'إعادة إرسال الرمز',
  _K.code: 'رمز التحقق',
  _K.codeSent: 'أرسلنا رمزًا إلى جوالك.',
  _K.newPassword: 'كلمة المرور الجديدة',
  _K.savePassword: 'حفظ كلمة المرور',
  _K.passwordChanged: 'تم تغيير كلمة المرور. سجّل الدخول بها.',
  _K.verifyTitle: 'تأكيد رقم الجوال',
  _K.verifyIntro: 'أدخل الرمز المكوّن من 6 أرقام الذي وصلك برسالة نصية.',
  _K.verifyNoCodeYet: 'اطلب رمزًا لتأكيد رقم جوالك.',
  _K.confirm: 'تأكيد',
  _K.signOut: 'تسجيل الخروج',
  _K.retry: 'إعادة المحاولة',
  _K.loadFailed: 'تعذّر تحميل حسابك.',
  _K.homeComingSoon: 'تصفّح المتاجر قادم قريبًا.',
  _K.required: 'هذا الحقل مطلوب',
  _K.codeFormat: 'الرمز 6 أرقام',
  _K.mfaNotSupported:
      'هذا الحساب يتطلب تحققًا إضافيًا ولا يمكن استخدامه في هذا التطبيق.',
  _K.welcome: 'أهلًا {name}',
  _K.errInvalidCredentials: 'رقم الجوال أو كلمة المرور غير صحيحة.',
  _K.errSuspended: 'هذا الحساب موقوف. تواصل مع الدعم.',
  _K.errClientNotAllowed: 'لا يمكن استخدام هذا الحساب في تطبيق العملاء.',
  _K.errPhoneTaken: 'هذا الرقم مسجل مسبقًا. سجّل الدخول أو استعد كلمة المرور.',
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
  _K.later: 'لاحقًا',
  _K.verifyBanner: 'أكّد رقم جوالك لتتمكن من الطلب.',
  _K.verifyNow: 'تأكيد الرقم',
  _K.reference: 'المرجع',
};

const _en = <_K, String>{
  _K.appTitle: 'Delivery',
  _K.phone: 'Mobile number',
  _K.phoneHint: '77x xxx xxx',
  _K.password: 'Password',
  _K.passwordRule: 'At least 10 characters',
  _K.name: 'Name',
  _K.signIn: 'Sign in',
  _K.signInTitle: 'Welcome back',
  _K.noAccount: 'No account? Create one',
  _K.register: 'Create account',
  _K.registerTitle: 'New account',
  _K.haveAccount: 'Have an account? Sign in',
  _K.forgotPassword: 'Forgot your password?',
  _K.resetTitle: 'Reset password',
  _K.resetIntro:
      'Enter your mobile number and we will send a code if it is registered.',
  _K.sendCode: 'Send code',
  _K.resendCode: 'Resend code',
  _K.code: 'Verification code',
  _K.codeSent: 'We sent a code to your phone.',
  _K.newPassword: 'New password',
  _K.savePassword: 'Save password',
  _K.passwordChanged: 'Password changed. Sign in with it.',
  _K.verifyTitle: 'Confirm your number',
  _K.verifyIntro: 'Enter the 6-digit code we sent by SMS.',
  _K.verifyNoCodeYet: 'Request a code to confirm your number.',
  _K.confirm: 'Confirm',
  _K.signOut: 'Sign out',
  _K.retry: 'Try again',
  _K.loadFailed: 'Your account could not be loaded.',
  _K.homeComingSoon: 'Browsing stores is coming soon.',
  _K.required: 'Required',
  _K.codeFormat: 'The code has 6 digits',
  _K.mfaNotSupported:
      'This account needs extra verification and cannot use this app.',
  _K.welcome: 'Hello {name}',
  _K.errInvalidCredentials: 'The mobile number or password is not correct.',
  _K.errSuspended: 'This account is suspended. Contact support.',
  _K.errClientNotAllowed: 'This account cannot use the customer app.',
  _K.errPhoneTaken:
      'This number is already registered. Sign in or reset your password.',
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
  _K.later: 'Later',
  _K.verifyBanner: 'Confirm your number to place orders.',
  _K.verifyNow: 'Confirm number',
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
