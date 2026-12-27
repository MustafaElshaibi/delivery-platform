import 'package:dp_mobile_core/design.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';

export 'package:dp_mobile_core/design.dart'
    show ActionBar, IconTile, Notice, Panel, StatusPill, Tone, toneColors;

/// Minus, the number, plus. A null callback disables its button.
class QuantityStepper extends StatelessWidget {
  const QuantityStepper({
    super.key,
    required this.quantity,
    required this.onLess,
    required this.onMore,
    this.lessKey,
    this.moreKey,
    this.numberKey,
    this.removes = false,
  });

  final int quantity;
  final VoidCallback? onLess;
  final VoidCallback? onMore;
  final Key? lessKey;
  final Key? moreKey;
  final Key? numberKey;

  /// The minus button takes the line away (the last one of it).
  final bool removes;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final theme = Theme.of(context);
    return DecoratedBox(
      decoration: BoxDecoration(
        color: context.palette.sunken,
        borderRadius: BorderRadius.circular(WasselRadius.full),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          IconButton(
            key: lessKey,
            tooltip: removes ? s.remove : s.decrease,
            onPressed: onLess,
            icon: Icon(
              removes ? Icons.delete_outline_rounded : Icons.remove_rounded,
              size: 20,
            ),
          ),
          ConstrainedBox(
            constraints: const BoxConstraints(minWidth: 24),
            child: PopOn(
              value: quantity,
              child: Text(
                '$quantity',
                key: numberKey,
                textAlign: TextAlign.center,
                style: theme.textTheme.titleMedium,
              ),
            ),
          ),
          IconButton(
            key: moreKey,
            tooltip: s.increase,
            onPressed: onMore,
            icon: Icon(
              Icons.add_rounded,
              size: 20,
              color: onMore == null ? null : theme.colorScheme.primary,
            ),
          ),
        ],
      ),
    );
  }
}

/// One product line of a quote or an order, with the amount the server gave it.
class OrderLine extends StatelessWidget {
  const OrderLine({
    super.key,
    required this.quantity,
    required this.name,
    required this.choices,
    required this.amount,
  });

  final int quantity;
  final String name;
  final List<String> choices;
  final String amount;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: WasselSpace.s1),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            '$quantity × ',
            style: TextStyle(
              color: theme.colorScheme.primary,
              fontWeight: FontWeight.w600,
            ),
          ),
          Expanded(
            // With large text the amount moves under the name instead of overflowing.
            child: Wrap(
              alignment: WrapAlignment.spaceBetween,
              spacing: WasselSpace.s3,
              children: [
                Text(name),
                Text(amount),
                if (choices.isNotEmpty)
                  SizedBox(
                    width: double.infinity,
                    child: Text(
                      choices.join(' · '),
                      style: theme.textTheme.bodySmall?.copyWith(
                        color: theme.colorScheme.onSurfaceVariant,
                      ),
                    ),
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
