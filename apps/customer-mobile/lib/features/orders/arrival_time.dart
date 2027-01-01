import 'package:dp_mobile_core/design.dart';
import 'package:material_ui/material_ui.dart';

/// Texts of the arrival time (D-175): always a range, counted from the store's acceptance.
class ArrivalStrings {
  const ArrivalStrings._({
    required this._minutes,
    required this._afterAccepting,
    required this._between,
    required this._late,
    required this.title,
  });

  final String _minutes;
  final String _afterAccepting;
  final String _between;
  final String _late;
  final String title;

  // The two numbers keep their order in Arabic too.
  static String _range(num from, num to) =>
      '\u2066${from.toInt()}–${to.toInt()}\u2069';

  String minutes(num from, num to) =>
      _minutes.replaceAll('{range}', _range(from, to));

  String afterAccepting(num from, num to) =>
      _afterAccepting.replaceAll('{range}', _range(from, to));

  String between(String from, String to) =>
      _between.replaceAll('{from}', from).replaceAll('{to}', to);

  String late(String time) => _late.replaceAll('{time}', time);

  static ArrivalStrings of(BuildContext context) =>
      Localizations.localeOf(context).languageCode == 'en' ? en : ar;

  static const ar = ArrivalStrings._(
    minutes: '{range} دقيقة',
    afterAccepting: 'يصل خلال {range} دقيقة من قبول المتجر',
    between: 'يصل بين {from} و{to}',
    late: 'تأخر طلبك. كان متوقعاً وصوله حتى {time}.',
    title: 'وقت الوصول المتوقع',
  );

  static const en = ArrivalStrings._(
    minutes: '{range} min',
    afterAccepting: 'Arrives {range} min after the store accepts',
    between: 'Arrives between {from} and {to}',
    late: 'Your order is running late. It was expected by {time}.',
    title: 'Expected arrival',
  );
}

/// What an order says about its arrival, in the phone's time as its other times; null for an
/// order without an arrival time. The server decides when it is late.
String? arrivalText(
  BuildContext context, {
  required num? fromMinutes,
  required num? toMinutes,
  required DateTime? earliest,
  required DateTime? latest,
  required bool? late,
}) {
  if (fromMinutes == null || toMinutes == null) return null;
  final t = ArrivalStrings.of(context);
  if (earliest == null || latest == null) {
    return t.afterAccepting(fromMinutes, toMinutes);
  }
  String time(DateTime at) =>
      MaterialLocalizations.of(context)
          .formatTimeOfDay(TimeOfDay.fromDateTime(at.toLocal()));
  return late ?? false
      ? t.late(time(latest))
      : t.between(time(earliest), time(latest));
}

/// The arrival time on the checkout page, before the order is sent.
class ArrivalPanel extends StatelessWidget {
  const ArrivalPanel({
    super.key,
    required this.fromMinutes,
    required this.toMinutes,
  });

  final num fromMinutes;
  final num toMinutes;

  @override
  Widget build(BuildContext context) {
    final t = ArrivalStrings.of(context);
    final theme = Theme.of(context);
    return Panel(
      key: const Key('checkout-arrival'),
      child: Row(
        children: [
          Icon(Icons.schedule_rounded, color: theme.colorScheme.primary),
          const SizedBox(width: WasselSpace.s3),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(t.title, style: theme.textTheme.titleMedium),
                Text(t.afterAccepting(fromMinutes, toMinutes)),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
