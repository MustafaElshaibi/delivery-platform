import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/formatting.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';

/// The time the customer chose, on the store city's clock (T-ORDER-011). Nothing for an order
/// for now, or for fields that cannot be read.
class DeliveryTime extends StatelessWidget {
  const DeliveryTime({
    super.key,
    required this.localDate,
    required this.localStart,
    required this.localEnd,
  });

  final String? localDate;
  final String? localStart;
  final String? localEnd;

  @override
  Widget build(BuildContext context) {
    final date = localDate;
    final start = localStart;
    final end = localEnd;
    if (date == null || start == null || end == null) {
      return const SizedBox.shrink();
    }
    final strings = AppStrings.of(context);
    final window = storeWindow(
      localDate: date,
      localStart: start,
      localEnd: end,
      languageCode: strings.locale.languageCode,
    );
    if (window == null) return const SizedBox.shrink();
    final theme = Theme.of(context);
    final colors = toneColors(context, Tone.waiting);
    return MergeSemantics(
      child: DecoratedBox(
        decoration: BoxDecoration(
          color: colors.background,
          borderRadius: BorderRadius.circular(WasselRadius.card),
        ),
        child: Padding(
          padding: const EdgeInsets.all(WasselSpace.s3),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Icon(Icons.event_rounded, color: colors.foreground),
              const SizedBox(width: WasselSpace.s3),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      strings.job.scheduledFor,
                      style: theme.textTheme.bodySmall?.copyWith(
                        color: colors.foreground,
                      ),
                    ),
                    Text(
                      window,
                      style: theme.textTheme.titleMedium?.copyWith(
                        color: colors.foreground,
                      ),
                    ),
                    Text(
                      strings.job.scheduledHint,
                      style: theme.textTheme.bodySmall?.copyWith(
                        color: colors.foreground,
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
