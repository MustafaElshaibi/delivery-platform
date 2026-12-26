import 'package:dp_mobile_core/design.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';

/// The step of the way an order is at (0 sent to 3 delivered), or null for a status that is not
/// a step of it: ended early, waiting for money or for the customer. The server decides the
/// status; this only places it on the line.
int? orderStep(String customerStatus) => switch (customerStatus) {
  'WAITING_FOR_STORE' || 'SCHEDULED' => 0,
  'BEING_PREPARED' || 'READY_FINDING_COURIER' || 'READY_COURIER_ASSIGNED' => 1,
  'ON_THE_WAY' => 2,
  'DELIVERED' => 3,
  _ => null,
};

/// The colour that goes with a status. An unknown one (a newer server) stays neutral.
Tone orderTone(String customerStatus) => switch (customerStatus) {
  'DELIVERED' || 'CANCELLED_REFUND_SUCCEEDED' => Tone.good,
  'REJECTED_BY_STORE' ||
  'STORE_DID_NOT_RESPOND' ||
  'DELIVERY_FAILED' ||
  'DELIVERY_PROBLEM' ||
  'CANCELLED_REFUND_FAILED' => Tone.bad,
  'ACTION_REQUIRED' ||
  'COMPLETING_PAYMENT' ||
  'WAITING_FOR_STORE' ||
  'SCHEDULED' ||
  'BEING_PREPARED' ||
  'READY_FINDING_COURIER' ||
  'READY_COURIER_ASSIGNED' ||
  'ON_THE_WAY' ||
  'CANCELLED_REFUND_PENDING' => Tone.waiting,
  _ => Tone.neutral,
};

/// Where the order stands: the status in words and, while it goes its normal way, the line of
/// four steps.
class OrderProgress extends StatelessWidget {
  const OrderProgress({super.key, required this.customerStatus, this.label});

  final String customerStatus;

  /// The status in other words than the usual ones, as for a scheduled order with its time.
  final String? label;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final theme = Theme.of(context);
    final step = orderStep(customerStatus);
    if (step == null) {
      final tone = orderTone(customerStatus);
      final colors = toneColors(context, tone);
      return Panel(
        color: colors.background,
        child: Row(
          children: [
            Icon(
              tone == Tone.bad
                  ? Icons.error_outline_rounded
                  : Icons.info_outline_rounded,
              size: 32,
              color: colors.foreground,
            ),
            const SizedBox(width: WasselSpace.s4),
            Expanded(
              child: Text(
                label ?? s.orderStatus(customerStatus),
                style: theme.textTheme.titleLarge,
              ),
            ),
          ],
        ),
      );
    }
    final steps = [
      (Icons.receipt_long_rounded, s.stepSent),
      (Icons.soup_kitchen_rounded, s.stepPreparing),
      (Icons.two_wheeler_rounded, s.stepOnTheWay),
      (Icons.check_rounded, s.stepDelivered),
    ];
    final done = theme.colorScheme.primary;
    final ahead = context.palette.sunken;
    return Panel(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            label ?? s.orderStatus(customerStatus),
            style: theme.textTheme.titleLarge,
          ),
          const SizedBox(height: WasselSpace.s4),
          // The status above says it in words; the line repeats it for the eye.
          ExcludeSemantics(
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                for (final (i, (icon, label)) in steps.indexed)
                  Expanded(
                    child: Column(
                      children: [
                        Row(
                          children: [
                            Expanded(
                              child: Container(
                                height: 4,
                                color: i == 0
                                    ? null
                                    : i <= step
                                    ? done
                                    : ahead,
                              ),
                            ),
                            Container(
                              width: 40,
                              height: 40,
                              decoration: BoxDecoration(
                                color: i <= step ? done : ahead,
                                shape: BoxShape.circle,
                              ),
                              child: Icon(
                                icon,
                                size: 20,
                                color: i <= step
                                    ? theme.colorScheme.onPrimary
                                    : theme.colorScheme.onSurfaceVariant,
                              ),
                            ),
                            Expanded(
                              child: Container(
                                height: 4,
                                color: i == steps.length - 1
                                    ? null
                                    : i < step
                                    ? done
                                    : ahead,
                              ),
                            ),
                          ],
                        ),
                        const SizedBox(height: 6),
                        Text(
                          label,
                          textAlign: TextAlign.center,
                          style: theme.textTheme.labelMedium?.copyWith(
                            fontWeight: i == step
                                ? FontWeight.w700
                                : FontWeight.w400,
                            color: i <= step
                                ? theme.colorScheme.onSurface
                                : theme.colorScheme.onSurfaceVariant,
                          ),
                        ),
                      ],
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
