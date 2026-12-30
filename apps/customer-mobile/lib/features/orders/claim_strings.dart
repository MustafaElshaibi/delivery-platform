/// Words of the wrong or missing item report (T-PAYMENT-009), Arabic first.
class ClaimStrings {
  const ClaimStrings._(this._ar);

  static ClaimStrings of(String languageCode) =>
      ClaimStrings._(languageCode != 'en');

  final bool _ar;

  String _t(String ar, String en) => _ar ? ar : en;

  String get title => _t('صنف خاطئ أو ناقص؟', 'Wrong or missing item?');
  String get report => _t('الإبلاغ عن صنف', 'Report an item');
  String deadline(String time) =>
      _t('يمكنك الإبلاغ حتى $time.', 'You can report until $time.');
  String get wrong => _t('وصل صنف خاطئ', 'A wrong item arrived');
  String get missing => _t('صنف ناقص', 'An item is missing');
  String get chooseItems =>
      _t('اختر الأصناف والكمية', 'Choose items and how many');
  String get note => _t('ماذا حدث؟ (اختياري)', 'What happened? (optional)');
  String get camera => _t('التقاط صورة', 'Take a photo');
  String get gallery => _t('اختيار صورة', 'Choose a photo');
  String get photoReady => _t('أُضيفت الصورة.', 'Photo added.');
  String get send => _t('إرسال البلاغ', 'Send the report');
  String get needItem =>
      _t('اختر صنفًا واحدًا على الأقل.', 'Choose at least one item.');
  String get needPhoto => _t('أضف صورة.', 'Add a photo.');
  String get cancel => _t('إلغاء', 'Cancel');
  String get cameraDenied =>
      _t('لم يُسمح باستخدام الكاميرا.', 'Camera access was not allowed.');
  String get photosDenied =>
      _t('لم يُسمح بالوصول إلى الصور.', 'Photo access was not allowed.');
  String get noCamera => _t('لا توجد كاميرا.', 'No camera is available.');
  String get unsupported =>
      _t('استخدم صورة JPEG أو PNG.', 'Use a JPEG or PNG picture.');
  String get tooLarge =>
      _t('الصورة أكبر من 10 ميغابايت.', 'The picture is larger than 10 MB.');
  String get pickFailed =>
      _t('تعذّر أخذ الصورة.', 'The photo could not be taken.');
  String get notifyOffered =>
      _t('المتجر يعرض إرسال الصنف', 'The store offers to send your item');
  String get notifyDecided =>
      _t('تم البت في بلاغك', 'Your item report was decided');
  String reported(String time) => _t('أُبلغ في $time', 'Reported $time');

  String status(String code) => switch (code) {
    'OPEN' => _t('قيد المراجعة', 'Being looked at'),
    'REPLACEMENT_OFFERED' => _t(
      'المتجر يعرض إرسال الصنف',
      'The store offers to send the item',
    ),
    'REPLACEMENT_ACCEPTED' => _t(
      'الصنف في الطريق إليك',
      'The item is on its way',
    ),
    'PROPOSED' => _t('قيد المراجعة', 'Being looked at'),
    'DECIDED' => _t('تم البت', 'Decided'),
    'REPLACED' => _t('أُرسل الصنف', 'Item sent'),
    _ => code,
  };

  String result(String code) => switch (code) {
    'STORE_AT_FAULT' ||
    'PLATFORM_AT_FAULT' => _t('قُبل بلاغك.', 'Your report was accepted.'),
    'NOT_PROVED' => _t('لم يثبت البلاغ.', 'The report was not proved.'),
    'CAUSE_UNKNOWN' => _t('لم يُعرف السبب.', 'The cause could not be found.'),
    _ => '',
  };

  String refundWaiting(String amount) => _t(
    'ستسترد $amount. سيُدفع نقدًا في المكتب أو بتحويل بنكي.',
    'You get back $amount, in cash at the office or by bank transfer.',
  );
  String refundPaid(String amount) =>
      _t('أُعيد إليك $amount.', '$amount was paid back to you.');
  String refundFailed(String amount) => _t(
    'تعذّر دفع $amount. سيعاد المحاولة.',
    'Paying $amount failed. It will be tried again.',
  );
  String get offerQuestion => _t(
    'يعرض المتجر إرسال الصنف بدل استرداد المال. هل تقبل؟',
    'The store offers to send the item instead of money back. Do you accept?',
  );
  String get accept => _t('نعم، أرسلوه', 'Yes, send it');
  String get decline => _t('لا، أريد استرداد المال', 'No, I want my money');
  String get receivedQuestion => _t('هل وصلك الصنف؟', 'Did the item arrive?');
  String get received => _t('وصلني', 'It arrived');
  String get notReceived => _t('لم يصلني', 'It did not arrive');

  String error(String code) => switch (code) {
    'CLAIM_TOO_LATE' => _t(
      'انتهت مهلة الإبلاغ.',
      'The time to report has passed.',
    ),
    'ITEM_ALREADY_CLAIMED' => _t(
      'سبق الإبلاغ عن هذا الصنف.',
      'This item was already reported.',
    ),
    'CLAIM_NOT_OFFERED' => _t(
      'الإبلاغ غير متاح.',
      'Reporting is not available.',
    ),
    'CLAIM_STATE_CONFLICT' => _t(
      'تغيّر البلاغ. أعد التحميل.',
      'The report changed. Reload.',
    ),
    _ => '',
  };
}
