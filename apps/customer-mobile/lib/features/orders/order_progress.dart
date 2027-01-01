import 'package:dp_mobile_core/design.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../home/home_strings.dart';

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
  const OrderProgress({
    super.key,
    required this.customerStatus,
    this.label,
    this.arrival,
    this.late = false,
    this.note,
    this.celebrate = false,
    this.onUpdates,
  });

  final String customerStatus;

  /// The status in other words than the usual ones, as for a scheduled order with its time.
  final String? label;

  /// When it arrives, as promised when ordering; [late] once that time has passed.
  final String? arrival;
  final bool late;

  /// A line under the status, such as when the store will have it ready.
  final String? note;

  /// The bag turns and paper falls over it once: the order was just sent, or just arrived.
  final bool celebrate;

  /// Opens the list of updates with their times.
  final VoidCallback? onUpdates;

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
    return Celebration(
      play: celebrate,
      child: Panel(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (celebrate) const Center(child: Bag3D(size: 132)),
            Text(
              label ?? s.orderStatus(customerStatus),
              style: theme.textTheme.titleLarge,
            ),
            if (arrival != null) ...[
              const SizedBox(height: 2),
              Text(
                arrival!,
                key: const Key('order-arrival'),
                style: theme.textTheme.titleMedium?.copyWith(
                  color: late
                      ? toneColors(context, Tone.waiting).foreground
                      : null,
                ),
              ),
            ],
            if (note != null) ...[
              const SizedBox(height: 2),
              Text(
                note!,
                key: const Key('order-ready-around'),
                style: theme.textTheme.bodyMedium?.copyWith(
                  color: theme.colorScheme.onSurfaceVariant,
                ),
              ),
            ],
            const SizedBox(height: WasselSpace.s4),
            // The status above says it in words; the line repeats it for the eye.
            JourneyTrack(
              stops: orderStops(s),
              step: step,
              live: customerStatus != 'SCHEDULED',
            ),
            if (onUpdates != null)
              Align(
                alignment: AlignmentDirectional.centerEnd,
                child: TextButton.icon(
                  key: const Key('order-updates'),
                  onPressed: onUpdates,
                  icon: const Icon(Icons.format_list_bulleted_rounded),
                  label: Text(HomeStrings.of(context).updates),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

/// The four stops of an order, in the order of [orderStep].
List<JourneyStop> orderStops(AppStrings s) => [
  JourneyStop(Icons.receipt_long_rounded, s.stepSent),
  JourneyStop(Icons.storefront_rounded, s.stepPreparing),
  JourneyStop(Icons.delivery_dining_rounded, s.stepOnTheWay),
  JourneyStop(Icons.home_rounded, s.stepDelivered),
];

/// "Ready around 5:40", in the phone's time as the other times of an order; null when unknown.
String? readyAroundText(BuildContext context, DateTime? at) => at == null
    ? null
    : HomeStrings.of(context).readyAround(
        MaterialLocalizations.of(context)
            .formatTimeOfDay(TimeOfDay.fromDateTime(at.toLocal())),
      );
