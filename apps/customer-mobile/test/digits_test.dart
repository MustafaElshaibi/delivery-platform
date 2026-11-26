import 'package:dp_customer/core/l10n/digits.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('Arabic-Indic and Persian digits become ASCII', () {
    expect(toAsciiDigits('١٢٣٤٥٦٧٨٩٠'), '1234567890');
    expect(toAsciiDigits('۱۲۳۴۵۶۷۸۹۰'), '1234567890');
    expect(toAsciiDigits('abc 12'), 'abc 12');
  });

  test('a phone as typed is sent without spaces, dashes or brackets', () {
    expect(normalizePhoneInput(' ٧٧١ ٢٣٤-٥٦٧ '), '771234567');
    expect(normalizePhoneInput('+967 (77) 123 4567'), '+967771234567');
  });
}
