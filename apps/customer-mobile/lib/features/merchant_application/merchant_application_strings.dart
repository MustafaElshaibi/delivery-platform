import 'package:material_ui/material_ui.dart';

/// Texts of "Add your store" (T-MERCHANT-009), Arabic and English.
class MerchantApplicationStrings {
  const MerchantApplicationStrings._(this.arabic);

  factory MerchantApplicationStrings.forLocale(Locale locale) =>
      MerchantApplicationStrings._(locale.languageCode != 'en');

  factory MerchantApplicationStrings.of(BuildContext context) =>
      MerchantApplicationStrings.forLocale(Localizations.localeOf(context));

  final bool arabic;

  String _t(String ar, String en) => arabic ? ar : en;

  String get entry => _t('أضف متجرك', 'Add your store');
  String get intro => _t(
    'أرسل بيانات متجرك ليراجعها فريقنا. لا يظهر المتجر للزبائن قبل الموافقة.',
    'Send us your store\'s details for review. Customers do not see it before it is approved.',
  );
  String get needs => _t(
    'تدير متجرك من لوحة المتاجر على الويب، بنفس كلمة المرور وبريد إلكتروني مؤكد.',
    'You run your store in the web store console, with the same password and a confirmed email.',
  );
  String get verifyFirst => _t(
    'أكّد رقم جوالك قبل إضافة متجرك.',
    'Verify your mobile number before adding your store.',
  );
  String get verifyNow => _t('تأكيد الرقم', 'Verify number');

  String get city => _t('المدينة', 'City');
  String get chooseCity => _t('اختر المدينة.', 'Choose a city.');
  String get kind => _t('نوع المتجر', 'Kind of store');
  String get chooseKind => _t('اختر نوع المتجر.', 'Choose the kind of store.');
  String get name => _t('اسم المتجر', 'Store name');
  String get nameAr =>
      _t('الاسم بالعربية (اختياري)', 'Name in Arabic (optional)');
  String get address => _t('عنوان المتجر', 'Store address');
  String get addressHint =>
      _t('الشارع وأقرب معلم', 'Street and nearest landmark');
  String get addressShort => _t(
    'اكتب العنوان (5 أحرف على الأقل).',
    'Write the address (at least 5 characters).',
  );
  String get phone => _t('هاتف المتجر (اختياري)', 'Store phone (optional)');
  String get note =>
      _t('ملاحظة للمراجعين (اختياري)', 'Note to the reviewers (optional)');
  String get position =>
      _t('موقع المتجر على الخريطة', 'Store position on the map');
  String get choosePosition =>
      _t('حدد موقع المتجر.', 'Set the position of the store.');
  String get noCities =>
      _t('لا يمكن إضافة متاجر الآن.', 'Stores cannot be added at the moment.');
  String get send => _t('إرسال الطلب', 'Send application');
  String get confirmTitle => _t('إرسال الطلب؟', 'Send the application?');
  String confirmBody(String store, String kind, String city) => _t(
    '$store، $kind، $city. لا يمكنك تعديل الطلب بعد إرساله.',
    '$store, $kind, $city. You cannot change an application after sending it.',
  );

  String get waitingTitle => _t('طلبك قيد المراجعة', 'Waiting for review');
  String get waitingBody => _t(
    'سيراجع فريقنا الطلب ونبلغك بالقرار هنا.',
    'Our team will review it and tell you the decision here.',
  );
  String get approvedTitle =>
      _t('تمت الموافقة على متجرك', 'Your store is approved');
  String get approvedBody => _t(
    'أكمل إعداد المتجر في لوحة المتاجر. يفتح الفرع بعد ضبط منطقة التوصيل وقبول المستندات.',
    'Finish setting up in the store console. The branch opens once its delivery area is set and its documents are accepted.',
  );
  String get rejectedTitle => _t('لم تتم الموافقة على الطلب', 'Not approved');
  String get closedTitle => _t('أُغلق الطلب', 'Application closed');
  String get unknownStatus =>
      _t('حالة الطلب غير معروفة', 'Unknown application state');
  String reason(String reason) => _t('السبب: $reason', 'Reason: $reason');
  String get applyAgain =>
      _t('يمكنك إرسال طلب جديد.', 'You can send a new application.');
  String get noMoreNow => _t(
    'وصلت إلى الحد الأقصى من الطلبات. حاول بعد فترة.',
    'You have reached the number of applications allowed for now. Try again later.',
  );

  String get nextSteps => _t('الخطوات التالية', 'What to do next');
  String get documents => _t(
    'المستندات المطلوبة (ترفعها من لوحة المتاجر):',
    'Documents needed (upload them in the store console):',
  );
  String get noDocuments => _t(
    'لا توجد مستندات مطلوبة لهذا النوع.',
    'No documents are required for this kind.',
  );
  String documentName(String type) => switch (type) {
    'COMMERCIAL_REGISTRATION' => _t('السجل التجاري', 'Commercial registration'),
    'OWNER_ID' => _t('هوية المالك', 'Owner ID'),
    'TAX_CERTIFICATE' => _t('الشهادة الضريبية', 'Tax certificate'),
    'ACTIVITY_LICENCE' => _t('رخصة النشاط', 'Activity licence'),
    'FOOD_SAFETY' => _t('شهادة سلامة الغذاء', 'Food safety certificate'),
    _ => _t('مستند آخر', 'Other document'),
  };
  String documentState(String status) => switch (status) {
    'ACCEPTED' => _t('مقبول', 'Accepted'),
    'SUBMITTED' => _t('مرفوع، قيد المراجعة', 'Uploaded, in review'),
    'REJECTED' => _t('مرفوض، ارفع غيره', 'Refused, upload another'),
    _ => _t('لم يُرفع', 'Not uploaded'),
  };

  String console(String url) => _t('لوحة المتاجر: $url', 'Store console: $url');
  String get consoleNoUrl => _t(
    'افتح لوحة المتاجر من متصفح على الويب.',
    'Open the store console in a web browser.',
  );
  String signIn(String email) => _t(
    'سجّل الدخول بالبريد $email وكلمة مرور هذا الحساب.',
    'Sign in with $email and this account\'s password.',
  );
  String get addEmailBody => _t(
    'لوحة المتاجر تسجّل الدخول بالبريد الإلكتروني. أضف بريدك وأكّده.',
    'The store console signs in with email. Add your email and confirm it.',
  );
  String get email => _t('البريد الإلكتروني', 'Email');
  String get emailInvalid => _t('أدخل بريدًا صحيحًا.', 'Enter a valid email.');
  String get password => _t('كلمة مرور حسابك', 'Your account password');
  String get sendCode => _t('إرسال الرمز', 'Send code');
  String codeSent(String email) =>
      _t('أرسلنا رمزًا إلى $email.', 'We sent a code to $email.');
  String get confirmEmail => _t('تأكيد البريد', 'Confirm email');

  String? forCode(String code) => switch (code) {
    'MERCHANT_APPLICATION_EXISTS' => _t(
      'لديك طلب قيد المراجعة.',
      'You already have an application waiting.',
    ),
    'MERCHANT_APPLICATION_LIMIT' => noMoreNow,
    'STORE_TYPE_NOT_AVAILABLE' => _t(
      'هذا النوع لم يعد متاحًا هنا. اختر غيره.',
      'This kind is no longer available here. Choose another.',
    ),
    'CITY_NOT_FOUND' => _t(
      'هذه المدينة لم تعد متاحة.',
      'This city is no longer available.',
    ),
    'PHONE_NOT_VERIFIED' => verifyFirst,
    'INVALID_CREDENTIALS' => _t(
      'كلمة المرور غير صحيحة.',
      'The password is not correct.',
    ),
    'IDENTIFIER_UNAVAILABLE' => _t(
      'لا يمكن استخدام هذا البريد.',
      'This email cannot be used.',
    ),
    _ => null,
  };
}
