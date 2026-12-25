import 'package:material_ui/material_ui.dart';

/// Short, readable order reference, the same as the console and the merchant board: the last six
/// characters of the id. Isolated so that it keeps its order inside Arabic text.
String orderRef(String id) {
  final hex = id.replaceAll('-', '');
  return '\u2066#${hex.substring(hex.length - 6).toUpperCase()}\u2069';
}

String dayAndTime(BuildContext context, DateTime at) {
  final loc = MaterialLocalizations.of(context);
  final local = at.toLocal();
  return '${loc.formatShortMonthDay(local)} · '
      '${loc.formatTimeOfDay(TimeOfDay.fromDateTime(local))}';
}
