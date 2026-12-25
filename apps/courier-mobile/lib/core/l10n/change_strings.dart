import 'package:material_ui/material_ui.dart';

/// Text about cash change and the courier's own change money (T-PAY-CASH-005), Arabic first.
/// Reached through `AppStrings.of(context).change`.
class ChangeStrings {
  const ChangeStrings._(this._ar);

  factory ChangeStrings.forLocale(Locale locale) =>
      ChangeStrings._(locale.languageCode != 'en');

  final bool _ar;
  String _t(String ar, String en) => _ar ? ar : en;

  String paysWith(String note, String change) => _t(
    'يدفع العميل بمبلغ $note: أحضر $change باقيًا',
    'Customer pays with $note: bring $change change',
  );

  String paysExact(String note) => _t(
    'يدفع العميل المبلغ بالضبط ($note)',
    'Customer pays the exact amount ($note)',
  );

  String get overpayment => _t(
    'المبلغ أكبر من المستحق. تُحتسب الزيادة دفعًا زائدًا ما لم يؤكد العميل في تطبيقه أنها إكرامية.',
    'This is more than due. The extra counts as an overpayment unless the customer confirms in their app that it is a tip.',
  );

  String get ownTitle => _t('فكّتك الخاصة', 'Your own change money');
  String get ownHelp => _t(
    'اختياري: كم تحمل من مالك الخاص لإعطاء الباقي؟ قله قبل بدء العمل ويمكنك تغييره خلال اليوم. لا يُحتسب ضمن نقد المنصة.',
    'Optional: how much of your own money do you carry for change? Say it before you go on duty; you can change it during the day. It is not counted as platform cash.',
  );
  String ownMaximum(String amount) =>
      _t('الحد الأقصى $amount', 'At most $amount');
  String ownDeclared(String amount, String time) => _t(
    'صرّحت اليوم بـ $amount (الساعة $time)',
    'Declared today: $amount (at $time)',
  );
  String get ownField => _t('المبلغ الذي تحمله', 'Amount you carry');
  String get ownSave => _t('حفظ', 'Save');
  String get ownInvalid => _t(
    'أدخل مبلغًا صحيحًا ضمن الحد',
    'Enter a valid amount within the maximum',
  );

  /// Messages for the own-change error codes, or null when the code is not one of them.
  String? forCode(String code) => switch (code) {
    'OWN_CHANGE_NOT_ENABLED' => _t(
      'التصريح عن الفكة غير مستخدم هنا',
      'Declaring change is not used here',
    ),
    'OWN_CHANGE_TOO_HIGH' => _t(
      'المبلغ أكبر من المسموح التصريح به',
      'This is more than you may declare',
    ),
    'OWN_CHANGE_PLATFORM_ONLY' => _t(
      'التصريح عن الفكة لمندوبي المنصة فقط',
      'Only platform couriers declare their change',
    ),
    _ => null,
  };
}
