import 'package:material_ui/material_ui.dart';

import '../networking/api_failure.dart';

/// Text of the account security screen, Arabic first.
class SecurityStrings {
  const SecurityStrings._(this._en);

  factory SecurityStrings.forLocale(Locale locale) =>
      SecurityStrings._(locale.languageCode == 'en');

  static SecurityStrings of(BuildContext context) =>
      SecurityStrings.forLocale(Localizations.localeOf(context));

  final bool _en;
  String _t(String ar, String en) => _en ? en : ar;

  String get title => _t('أمان الحساب', 'Account security');
  String get password => _t('تغيير كلمة المرور', 'Change password');
  String get passwordIntro => _t(
    'تغيير كلمة المرور يسجّل الخروج من أجهزتك الأخرى.',
    'Changing your password signs out your other devices.',
  );
  String get currentPassword => _t('كلمة المرور الحالية', 'Current password');
  String get newPassword => _t('كلمة المرور الجديدة', 'New password');
  String get repeatPassword =>
      _t('أعد كتابة كلمة المرور الجديدة', 'Repeat the new password');
  String get passwordChanged => _t(
    'تغيّرت كلمة المرور، وسُجّل الخروج من أجهزتك الأخرى.',
    'Password changed. Your other devices were signed out.',
  );
  String get currentWrong => _t(
    'لم تُقبل كلمة المرور الحالية: إما أنها خاطئة أو أن المحاولات كثرت. انتظر ثم حاول مرة أخرى.',
    'The current password was not accepted. It is wrong, or there were too many attempts: wait and try again.',
  );
  String get weakPassword => _t(
    'اختر كلمة مرور أطول وأقل شيوعًا، دون اسمك أو رقم هاتفك أو بريدك أو اسم المنصة.',
    'Choose a longer, less common password without your name, phone number, email or the platform name.',
  );
  String get required => _t('مطلوب', 'Required');
  String get passwordRule =>
      _t('استخدم من 10 إلى 128 حرفًا.', 'Use 10 to 128 characters.');
  String get mismatch =>
      _t('كلمتا المرور غير متطابقتين.', 'The two passwords do not match.');
  String get devices => _t('الأجهزة المسجّل دخولها', 'Signed-in devices');
  String get devicesIntro => _t(
    'كل مكان سُجّل فيه الدخول إلى حسابك. أنهِ ما لا تعرفه منها.',
    'Every place your account is signed in. End any you do not recognise.',
  );
  String get thisDevice => _t('هذا الجهاز', 'This device');
  String get lastUsed => _t('آخر استخدام', 'Last used');
  String get endSession => _t('تسجيل الخروج', 'Sign out');
  String get endOthers =>
      _t('تسجيل الخروج من كل الأجهزة الأخرى', 'Sign out all other devices');
  String get retry => _t('إعادة المحاولة', 'Retry');
  String get confirmTitle => _t('أكّد أنك أنت', 'Confirm it is you');
  String get code => _t(
    'رمز تطبيق المصادقة أو رمز استرداد',
    'Authenticator code or recovery code',
  );
  String get confirm => _t('تأكيد', 'Confirm');
  String get cancel => _t('إلغاء', 'Cancel');

  String app(String clientType) => switch (clientType) {
    'CUSTOMER_APP' => _t('تطبيق العملاء', 'Customer app'),
    'COURIER_APP' => _t('تطبيق المندوب', 'Courier app'),
    'MERCHANT_WEB' => _t('بوابة التاجر', 'Merchant portal'),
    'ADMIN_WEB' => _t('لوحة الإدارة', 'Admin console'),
    _ => clientType,
  };

  String failure(Object error) => switch (toApiFailure(error)) {
    NetworkUnavailable() => _t(
      'لا يوجد اتصال بالإنترنت.',
      'No internet connection.',
    ),
    SessionEnded() => _t(
      'انتهت الجلسة. سجّل الدخول من جديد.',
      'Your session ended. Sign in again.',
    ),
    ServerRejection(code: 'STEP_UP_FAILED') => _t(
      'لم يتطابق ما أدخلته.',
      'That did not match.',
    ),
    ServerRejection(code: 'RATE_LIMITED') => _t(
      'محاولات كثيرة. انتظر بضع دقائق.',
      'Too many attempts. Wait a few minutes.',
    ),
    _ => _t(
      'تعذّر تنفيذ ذلك. حاول مرة أخرى.',
      'This could not be done. Try again.',
    ),
  };
}
