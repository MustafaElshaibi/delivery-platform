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

  String get profile => _t('بياناتي', 'My details');
  String get name => _t('الاسم', 'Name');
  String get phone => _t('رقم الهاتف', 'Phone number');
  String get email => _t('البريد الإلكتروني', 'Email');
  String get none => _t('غير مضاف', 'Not added');
  String get confirmed => _t('مؤكَّد', 'Confirmed');
  String get notConfirmed => _t('غير مؤكَّد', 'Not confirmed');
  String get change => _t('تغيير', 'Change');
  String get add => _t('إضافة', 'Add');
  String get save => _t('حفظ', 'Save');
  String get changePhone => _t('تغيير رقم الهاتف', 'Change phone number');
  String get newPhone => _t('الرقم الجديد', 'New number');
  String get changeEmail => _t('البريد الإلكتروني', 'Email address');
  String get newEmail => _t('عنوان البريد', 'Email address');
  String get sendCode => _t('أرسل الرمز', 'Send the code');
  String get changeIntro => _t(
    'نرسل رمزاً إلى الرقم أو البريد الجديد. لا يتغير شيء حتى تكتب الرمز هنا، وبعدها يُسجَّل الخروج من أجهزتك الأخرى.',
    'We send a code to the new number or email. Nothing changes until you type it here; then your other devices are signed out.',
  );
  String codeSentTo(String to) => _t(
    'اكتب الرمز المكوّن من ستة أرقام الذي أُرسل إلى \u2066$to\u2069',
    'Type the six-digit code sent to \u2066$to\u2069',
  );
  String get sixDigits => _t('الرمز', 'Code');
  String get startAgain =>
      _t('لم يصل؟ أرسل من جديد', 'Not received? Send again');
  String get saved => _t('حُفظ التغيير.', 'Saved.');

  /// Refusals of the profile page; the others as everywhere.
  String profileFailure(Object error) => switch (toApiFailure(error)) {
    ServerRejection(code: 'INVALID_CREDENTIALS') => currentWrong,
    ServerRejection(code: 'INVALID_PHONE') => _t(
      'رقم الهاتف غير صحيح لهذا البلد.',
      'This phone number is not valid for this country.',
    ),
    ServerRejection(code: 'INVALID_EMAIL') => _t(
      'عنوان البريد غير صحيح.',
      'This email address is not valid.',
    ),
    ServerRejection(code: 'IDENTIFIER_UNAVAILABLE') => _t(
      'هذا الرقم أو البريد مستخدم في حساب آخر.',
      'This number or email is used by another account.',
    ),
    ServerRejection(code: 'VERIFICATION_FAILED') => _t(
      'الرمز غير صحيح أو انتهت مدته.',
      'The code is wrong or has expired.',
    ),
    ServerRejection(code: 'OTP_RESEND_TOO_SOON' || 'OTP_LIMIT_REACHED') => _t(
      'أُرسل رمز قبل قليل. انتظر ثم حاول مرة أخرى.',
      'A code was sent a short while ago. Wait, then try again.',
    ),
    _ => failure(error),
  };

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
