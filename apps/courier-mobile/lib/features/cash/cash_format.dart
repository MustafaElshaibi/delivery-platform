import 'package:material_ui/material_ui.dart';

String dayAndTime(BuildContext context, DateTime at) {
  final loc = MaterialLocalizations.of(context);
  final local = at.toLocal();
  return '${loc.formatShortMonthDay(local)} · '
      '${loc.formatTimeOfDay(TimeOfDay.fromDateTime(local))}';
}
