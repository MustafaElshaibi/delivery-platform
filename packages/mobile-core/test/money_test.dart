import 'package:flutter_test/flutter_test.dart';
import 'package:dp_mobile_core/formatting.dart';

/// Strips the left-to-right isolate the formatter wraps around amounts for RTL text.
String plain(String s) => s.replaceAll('\u2066', '').replaceAll('\u2069', '');

void main() {
  test('two minor digits (YER)', () {
    expect(
      plain(formatMoney('150000', exponent: 2, currency: 'YER')),
      '1,500.00 YER',
    );
    expect(plain(formatMoney('5', exponent: 2, currency: 'YER')), '0.05 YER');
    expect(plain(formatMoney('0', exponent: 2, currency: 'YER')), '0.00 YER');
  });

  test('three minor digits (KWD, OMR, BHD)', () {
    expect(
      plain(formatMoney('1250', exponent: 3, currency: 'KWD')),
      '1.250 KWD',
    );
    expect(plain(formatMoney('7', exponent: 3, currency: 'OMR')), '0.007 OMR');
  });

  test('no minor digits', () {
    expect(
      plain(formatMoney('1234567', exponent: 0, currency: 'XAF')),
      '1,234,567 XAF',
    );
    expect(plain(formatMoney('0', exponent: 0, currency: 'XAF')), '0 XAF');
  });

  test('negative amounts (discounts, rounding)', () {
    expect(
      plain(formatMoney('-50', exponent: 2, currency: 'YER')),
      '-0.50 YER',
    );
    expect(
      plain(formatMoney('-123456', exponent: 2, currency: 'YER')),
      '-1,234.56 YER',
    );
  });

  test('amounts beyond double precision stay exact', () {
    // 2^53 + 1 cannot be represented as a double.
    expect(
      plain(formatMoney('9007199254740993', exponent: 2, currency: 'YER')),
      '90,071,992,547,409.93 YER',
    );
  });

  test('wrapped in a left-to-right isolate for Arabic text', () {
    final s = formatMoney('100', exponent: 2, currency: 'YER');
    expect(s.startsWith('\u2066'), isTrue);
    expect(s.endsWith('\u2069'), isTrue);
  });

  test('zero detection', () {
    expect(isZeroMinor('0'), isTrue);
    expect(isZeroMinor('000'), isTrue);
    expect(isZeroMinor('-0'), isTrue);
    expect(isZeroMinor('1'), isFalse);
  });

  test('refuses what is not an integer of minor units', () {
    expect(
      () => formatMoney('12.5', exponent: 2, currency: 'YER'),
      throwsFormatException,
    );
    expect(
      () => formatMoney('1', exponent: -1, currency: 'YER'),
      throwsArgumentError,
    );
  });

  group('parseMoneyInput', () {
    test('whole amounts and decimals into minor units', () {
      expect(parseMoneyInput('1700', exponent: 2), '170000');
      expect(parseMoneyInput('1,700.5', exponent: 2), '170050');
      expect(parseMoneyInput(' 0.05 ', exponent: 2), '5');
      expect(parseMoneyInput('1.250', exponent: 3), '1250');
      expect(parseMoneyInput('500', exponent: 0), '500');
      expect(parseMoneyInput('12.', exponent: 2), '1200');
    });

    test('Arabic digits and separators', () {
      expect(parseMoneyInput('١٧٠٠', exponent: 2), '170000');
      expect(parseMoneyInput('١٬٧٠٠٫٥', exponent: 2), '170050');
      expect(parseMoneyInput('۱۵', exponent: 2), '1500');
    });

    test('refuses what is not an amount', () {
      for (final bad in [
        '',
        'abc',
        '-5',
        '1.234',
        '1e3',
        '.5',
        '1..2',
        '5 YER',
      ]) {
        expect(parseMoneyInput(bad, exponent: 2), isNull, reason: bad);
      }
      expect(parseMoneyInput('1.5', exponent: 0), isNull);
    });

    test('round-trips with formatMoney', () {
      for (final minor in ['0', '5', '170000', '123456789012']) {
        final shown = plain(formatMoney(minor, exponent: 2, currency: 'YER'));
        expect(
          parseMoneyInput(shown.replaceAll(' YER', ''), exponent: 2),
          minor,
        );
      }
    });
  });
}
