import 'package:dp_customer/core/l10n/market_language.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart' show Locale;

void main() {
  test('the phone language is used when offered, else the market default', () {
    const english = Locale('en');
    const french = Locale('fr');
    const both = (offered: ['ar', 'en'], fallback: 'en');
    const arabicOnly = (offered: ['ar'], fallback: 'ar');

    expect(forcedLocale(null, english), isNull);
    expect(forcedLocale(both, english), isNull);
    expect(forcedLocale(both, french), english);
    expect(forcedLocale(arabicOnly, english), const Locale('ar'));
  });
}
