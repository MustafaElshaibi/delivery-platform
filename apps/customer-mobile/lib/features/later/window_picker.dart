import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/formatting.dart';
import 'package:material_ui/material_ui.dart';

import 'later_strings.dart';

/// The key of one window's line in the picker.
Key windowKey(OfferedWindowDto window) =>
    Key('window-${window.startsAt.toUtc().toIso8601String()}');

/// The windows the server offers, one day at a time, in the store city's own words. A window
/// whose local fields cannot be read is left out rather than shown wrongly.
class WindowPicker extends StatefulWidget {
  const WindowPicker({
    super.key,
    required this.windows,
    required this.strings,
    required this.onPick,
    this.selected,
  });

  final List<OfferedWindowDto> windows;
  final LaterStrings strings;
  final DateTime? selected;

  /// Null while a chosen window is being priced.
  final ValueChanged<OfferedWindowDto>? onPick;

  @override
  State<WindowPicker> createState() => _WindowPickerState();
}

class _WindowPickerState extends State<WindowPicker> {
  String? _day;

  @override
  Widget build(BuildContext context) {
    final t = widget.strings;
    final theme = Theme.of(context);
    final lang = t.languageCode;
    final shown = [
      for (final w in widget.windows)
        if (storeDay(w.localDate, lang) != null &&
            storeHours(w.localStart, w.localEnd, lang) != null)
          w,
    ];
    if (shown.isEmpty) return Text(t.noTimes, key: const Key('no-times'));
    final days = {for (final w in shown) w.localDate}.toList();
    final chosen = shown
        .where((w) => w.startsAt == widget.selected)
        .firstOrNull
        ?.localDate;
    final day = days.contains(_day) ? _day! : chosen ?? days.first;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Wrap(
          spacing: WasselSpace.s2,
          runSpacing: WasselSpace.s2,
          children: [
            for (final d in days)
              ChoiceChip(
                key: Key('day-$d'),
                label: Text(storeDay(d, lang)!),
                selected: d == day,
                onSelected: (_) => setState(() => _day = d),
              ),
          ],
        ),
        const SizedBox(height: WasselSpace.s2),
        for (final w in shown)
          if (w.localDate == day)
            ListTile(
              key: windowKey(w),
              contentPadding: EdgeInsets.zero,
              selected: w.startsAt == widget.selected,
              leading: Icon(
                w.startsAt == widget.selected
                    ? Icons.check_circle_rounded
                    : Icons.schedule_rounded,
              ),
              title: Text(storeHours(w.localStart, w.localEnd, lang)!),
              onTap: widget.onPick == null ? null : () => widget.onPick!(w),
            ),
        const SizedBox(height: WasselSpace.s2),
        Text(
          t.cityTime,
          style: theme.textTheme.bodySmall?.copyWith(
            color: theme.colorScheme.onSurfaceVariant,
          ),
        ),
      ],
    );
  }
}

/// The picker on a sheet; returns the window tapped, or null when closed.
Future<OfferedWindowDto?> showWindowSheet(
  BuildContext context, {
  required List<OfferedWindowDto> windows,
  required LaterStrings strings,
  DateTime? selected,
}) => showModalBottomSheet<OfferedWindowDto>(
  context: context,
  isScrollControlled: true,
  useSafeArea: true,
  showDragHandle: true,
  builder: (context) => SingleChildScrollView(
    padding: const EdgeInsets.fromLTRB(16, 0, 16, 24),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Semantics(
          header: true,
          child: Text(
            strings.chooseTitle,
            style: Theme.of(context).textTheme.titleLarge,
          ),
        ),
        const SizedBox(height: WasselSpace.s3),
        WindowPicker(
          windows: windows,
          strings: strings,
          selected: selected,
          onPick: (w) => Navigator.of(context).pop(w),
        ),
      ],
    ),
  ),
);
