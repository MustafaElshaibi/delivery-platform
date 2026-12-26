/// Times of orders for a later time (T-ORDER-011), always on the store city's clock.
///
/// The server sends a window's local date and clock next to its instants. Nothing here reads the
/// phone's time zone or locale: all arithmetic is on UTC values, so a phone set to another zone
/// shows the same words. No relative words ("today", "tomorrow") either, which turn wrong at
/// midnight: every time carries its day and date.
library;

const _weekdays = {
  'ar': [
    'الاثنين',
    'الثلاثاء',
    'الأربعاء',
    'الخميس',
    'الجمعة',
    'السبت',
    'الأحد',
  ],
  'en': [
    'Monday',
    'Tuesday',
    'Wednesday',
    'Thursday',
    'Friday',
    'Saturday',
    'Sunday',
  ],
};

const _months = {
  'ar': [
    'يناير',
    'فبراير',
    'مارس',
    'أبريل',
    'مايو',
    'يونيو',
    'يوليو',
    'أغسطس',
    'سبتمبر',
    'أكتوبر',
    'نوفمبر',
    'ديسمبر',
  ],
  'en': [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ],
};

String _lang(String languageCode) => languageCode == 'en' ? 'en' : 'ar';

/// A `YYYY-MM-DD` of the store's calendar, or null when it is not one.
DateTime? _date(String localDate) {
  final m = RegExp(r'^(\d{4})-(\d{2})-(\d{2})$').firstMatch(localDate);
  if (m == null) return null;
  final year = int.parse(m[1]!);
  final month = int.parse(m[2]!);
  final day = int.parse(m[3]!);
  final date = DateTime.utc(year, month, day);
  return date.month == month && date.day == day ? date : null;
}

/// Minutes from midnight of an `HH:mm`, or null when it is not one.
int? _minutes(String clock) {
  final m = RegExp(r'^(\d{2}):(\d{2})$').firstMatch(clock);
  if (m == null) return null;
  final hour = int.parse(m[1]!);
  final minute = int.parse(m[2]!);
  return hour < 24 && minute < 60 ? hour * 60 + minute : null;
}

String _twelve(int minutes) {
  final hour = minutes ~/ 60 % 12;
  final minute = (minutes % 60).toString().padLeft(2, '0');
  return '${hour == 0 ? 12 : hour}:$minute';
}

String _half(int minutes, String lang) => minutes < 12 * 60
    ? (lang == 'ar' ? 'ص' : 'am')
    : (lang == 'ar' ? 'م' : 'pm');

/// The no-break space keeps "pm" on the line of its time.
String _clock(int minutes, String lang) =>
    '${_twelve(minutes)}\u00a0${_half(minutes, lang)}';

/// "Wednesday 30 December" / "الأربعاء 30 ديسمبر"; null for a date that cannot be read.
String? storeDay(String localDate, String languageCode) {
  final date = _date(localDate);
  if (date == null) return null;
  final lang = _lang(languageCode);
  return '${_weekdays[lang]![date.weekday - 1]} ${date.day} '
      '${_months[lang]![date.month - 1]}';
}

/// "1:00–2:00 pm" / "من 1:00 إلى 2:00 م". Arabic uses words, not a dash, so that the two times
/// cannot swap places in right-to-left text. Null for a clock that cannot be read.
String? storeHours(String localStart, String localEnd, String languageCode) {
  final from = _minutes(localStart);
  final to = _minutes(localEnd);
  if (from == null || to == null) return null;
  final lang = _lang(languageCode);
  final same = _half(from, lang) == _half(to, lang);
  final start = same ? _twelve(from) : _clock(from, lang);
  return lang == 'ar'
      ? 'من $start إلى ${_clock(to, lang)}'
      : same
      ? '$start–${_clock(to, lang)}'
      : '$start – ${_clock(to, lang)}';
}

/// The day and the hours of a window, or null when either cannot be read.
String? storeWindow({
  required String localDate,
  required String localStart,
  required String localEnd,
  required String languageCode,
}) {
  final day = storeDay(localDate, languageCode);
  final hours = storeHours(localStart, localEnd, languageCode);
  if (day == null || hours == null) return null;
  return '$day${_lang(languageCode) == 'ar' ? '،' : ','} $hours';
}

/// Another instant of the same order (a deadline) on the store's clock, with its day.
///
/// The API gives such instants without local fields, so the city's offset is taken from the
/// window: what its local date and clock say, against its instant. A city that changes its clocks
/// between the two would be an hour off; the launch markets do not. Null when the window's fields
/// cannot be read.
String? storeMoment(
  DateTime instant, {
  required DateTime startsAt,
  required String localDate,
  required String localStart,
  required String languageCode,
}) {
  final date = _date(localDate);
  final minutes = _minutes(localStart);
  if (date == null || minutes == null) return null;
  final offset = date
      .add(Duration(minutes: minutes))
      .difference(startsAt.toUtc());
  final local = instant.toUtc().add(offset);
  final lang = _lang(languageCode);
  final day =
      '${_weekdays[lang]![local.weekday - 1]} ${local.day} '
      '${_months[lang]![local.month - 1]}';
  return '$day${lang == 'ar' ? '،' : ','} '
      '${_clock(local.hour * 60 + local.minute, lang)}';
}
