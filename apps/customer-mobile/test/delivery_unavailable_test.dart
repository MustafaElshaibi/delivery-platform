import 'package:dp_customer/core/l10n/app_strings.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

/// T-DELIVERY-011: a store with only its own couriers, and none now, refuses the quote with a
/// text of its own instead of the generic error.
void main() {
  test('DELIVERY_UNAVAILABLE has its own text in both languages', () {
    final ar = AppStrings.forLocale(const Locale('ar'));
    final en = AppStrings.forLocale(const Locale('en'));

    expect(
      en.forCode('DELIVERY_UNAVAILABLE'),
      'This store cannot deliver orders right now.',
    );
    expect(
      ar.forCode('DELIVERY_UNAVAILABLE'),
      'لا يستطيع هذا المتجر توصيل الطلبات الآن.',
    );
  });
}
