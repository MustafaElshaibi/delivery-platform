/// Words of the courier's side of wrong or missing item reports (T-PAYMENT-009), Arabic first.
class ClaimStrings {
  const ClaimStrings._(this._ar);

  static ClaimStrings of(String languageCode) =>
      ClaimStrings._(languageCode != 'en');

  final bool _ar;

  String _t(String ar, String en) => _ar ? ar : en;

  String get title => _t('بلاغات الأصناف', 'Item reports');
  String get intro => _t(
    'أصناف أبلغ العملاء أنها خاطئة أو ناقصة في توصيلاتك. ردّك يساعد على القرار. لا يُخصم منك شيء تلقائيًا.',
    'Items customers reported as wrong or missing in your deliveries. Your answer helps the decision. Nothing is charged to you automatically.',
  );
  String get none => _t('لا توجد بلاغات.', 'No reports.');
  String get notifyToAnswer => _t(
    'بلاغ عن صنف بانتظار ردك',
    'An item report is waiting for your answer',
  );
  String order(String number) => _t('الطلب $number', 'Order $number');
  String get wrong => _t('صنف خاطئ', 'Wrong item');
  String get missing => _t('صنف ناقص', 'Missing item');
  String answerBy(String time) => _t('رد قبل $time', 'Answer by $time');
  String get note => _t('ملاحظة (اختيارية)', 'Note (optional)');
  String get agree => _t('أوافق', 'I agree');
  String get disagree => _t('لا أوافق', 'I disagree');
  String get unsure => _t('لست متأكدًا', 'I am not sure');
  String answered(String response) =>
      _t('رددت: $response', 'You answered: $response');
  String get closed => _t('تم البت.', 'Decided.');
  String get more => _t('المزيد', 'More');
  String get alreadyAnswered => _t(
    'سبق الرد أو أُغلق البلاغ.',
    'Already answered, or the report is closed.',
  );
}
