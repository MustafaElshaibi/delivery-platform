import 'package:dp_mobile_core/formatting.dart';
import 'package:flutter_test/flutter_test.dart';

/// The store city's clock in words. Run with another `TZ` too: nothing may change.
void main() {
  String? window(
    String start,
    String end, {
    String date = '2026-12-30',
    String lang = 'en',
  }) => storeWindow(
    localDate: date,
    localStart: start,
    localEnd: end,
    languageCode: lang,
  );

  test('day, date and hours in both languages', () {
    expect(
      window('13:00', '14:00'),
      'Wednesday 30 December, 1:00–2:00\u00a0pm',
    );
    expect(
      window('13:00', '14:00', lang: 'ar'),
      'الأربعاء 30 ديسمبر، من 1:00 إلى 2:00\u00a0م',
    );
  });

  test('noon and midnight name both halves', () {
    expect(
      window('11:00', '12:00'),
      'Wednesday 30 December, 11:00\u00a0am – 12:00\u00a0pm',
    );
    expect(
      window('23:00', '00:00'),
      'Wednesday 30 December, 11:00\u00a0pm – 12:00\u00a0am',
    );
    // A window after midnight belongs to the next day (D-131).
    expect(
      window('00:00', '01:00', date: '2027-01-01'),
      'Friday 1 January, 12:00–1:00\u00a0am',
    );
    expect(
      window('23:00', '00:00', lang: 'ar'),
      'الأربعاء 30 ديسمبر، من 11:00\u00a0م إلى 12:00\u00a0ص',
    );
  });

  test('what cannot be read is left out, never thrown', () {
    expect(window('25:00', '26:00'), isNull);
    expect(window('13:00', ''), isNull);
    expect(window('13:00', '14:00', date: '2026-02-30'), isNull);
    expect(window('13:00', '14:00', date: 'tomorrow'), isNull);
  });

  test('a deadline is read on the clock of the window, across midnight', () {
    String? moment(DateTime at, {String lang = 'en'}) => storeMoment(
      at,
      // 00:30 on Thursday in Aden (UTC+3).
      startsAt: DateTime.utc(2026, 12, 30, 21, 30),
      localDate: '2026-12-31',
      localStart: '00:30',
      languageCode: lang,
    );
    expect(
      moment(DateTime.utc(2026, 12, 30, 19, 30)),
      'Wednesday 30 December, 10:30\u00a0pm',
    );
    expect(
      moment(DateTime.utc(2026, 12, 30, 21)),
      'Thursday 31 December, 12:00\u00a0am',
    );
    expect(
      moment(DateTime.utc(2026, 12, 30, 19, 30), lang: 'ar'),
      'الأربعاء 30 ديسمبر، 10:30\u00a0م',
    );
    // The same instant given in the phone's own zone reads the same.
    expect(
      moment(DateTime.utc(2026, 12, 30, 21).toLocal()),
      'Thursday 31 December, 12:00\u00a0am',
    );
  });
}
