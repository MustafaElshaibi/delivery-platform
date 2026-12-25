import 'package:dp_mobile_core/formatting.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';

/// "Customer pays with X: bring Y change" (T-PAY-CASH-005), both amounts from the server. Null
/// when the server says nothing: the customer did not say, or the note no longer covers the total.
Widget? changeLine(
  BuildContext context, {
  required Key key,
  required String? paysWithMinor,
  required String? changeMinor,
  required int exponent,
  required String currency,
}) {
  if (paysWithMinor == null || changeMinor == null) return null;
  final s = AppStrings.of(context).change;
  String money(String minor) =>
      formatMoney(minor, exponent: exponent, currency: currency);
  return Text(
    BigInt.parse(changeMinor) == BigInt.zero
        ? s.paysExact(money(paysWithMinor))
        : s.paysWith(money(paysWithMinor), money(changeMinor)),
    key: key,
  );
}
