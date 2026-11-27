import 'digits.dart';

/// Formats an amount of minor units for display. The API sends money as a decimal string of minor
/// units (D-003a); this never converts to a floating-point number, so no amount is ever rounded.
///
/// [exponent] is the currency's number of minor digits (YER 2, KWD 3, a 0-digit currency 0); it
/// comes from the store's currency, because a quote carries only the currency code.
///
/// The result uses ASCII digits and is wrapped in a left-to-right isolate, so "1,500.00 YER" keeps
/// its order inside Arabic, right-to-left text.
String formatMoney(
  String minor, {
  required int exponent,
  required String currency,
}) {
  if (exponent < 0) throw ArgumentError.value(exponent, 'exponent');
  final value = BigInt.parse(minor.trim());
  final negative = value.isNegative;
  final digits = value.abs().toString().padLeft(exponent + 1, '0');
  final whole = digits.substring(0, digits.length - exponent);
  final fraction = digits.substring(digits.length - exponent);

  final grouped = StringBuffer();
  for (var i = 0; i < whole.length; i++) {
    if (i > 0 && (whole.length - i) % 3 == 0) grouped.write(',');
    grouped.write(whole[i]);
  }
  final amount = exponent == 0 ? '$grouped' : '$grouped.$fraction';
  return '\u2066${negative ? '-' : ''}$amount $currency\u2069';
}

/// Whether an amount of minor units is zero (a fee line that need not be shown).
bool isZeroMinor(String minor) => BigInt.parse(minor.trim()) == BigInt.zero;

/// Parses an amount the user typed ("1,500", "1500.5", "١٥٠٠") into minor units as a decimal
/// string, for the API. Arabic-Indic digits, spaces, grouping commas and the Arabic decimal
/// separator (٫) are accepted. Returns null for anything else: a negative amount, letters, or
/// more decimals than the currency has. Never goes through a floating-point number.
String? parseMoneyInput(String input, {required int exponent}) {
  if (exponent < 0) throw ArgumentError.value(exponent, 'exponent');
  final text = toAsciiDigits(input.trim())
      .replaceAll('٫', '.')
      .replaceAll(RegExp(r'[\s,٬]'), '');
  final match = RegExp(r'^(\d+)(?:\.(\d*))?$').firstMatch(text);
  if (match == null) return null;
  final fraction = match.group(2) ?? '';
  if (fraction.length > exponent) return null;
  final minor = BigInt.parse(
    '${match.group(1)}${fraction.padRight(exponent, '0')}',
  );
  return minor.toString();
}
