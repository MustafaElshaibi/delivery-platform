import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart' show RealtimeStatus;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/l10n/localized.dart';
import '../later/order_window_card.dart';
import '../../core/providers.dart';
import '../../core/routing/gate.dart';
import '../orders/arrival_time.dart';
import '../orders/order_progress.dart';
import '../shop_providers.dart';
import '../stores/store_pictures.dart';

/// The order on its way, if there is one; nothing otherwise, also while loading or offline
/// (the order list stays one tap away).
class ActiveOrderCard extends ConsumerWidget {
  const ActiveOrderCard({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    ref.listen(realtimeMessagesProvider, (_, next) {
      final event = next.value?.event;
      if (event == 'order.status_changed' ||
          event == 'delivery.status_changed') {
        ref.invalidate(activeOrderProvider);
      }
    });
    ref.listen(realtimeStatusProvider, (previous, next) {
      if (next.value == RealtimeStatus.live &&
          previous?.value != RealtimeStatus.live) {
        ref.invalidate(activeOrderProvider);
      }
    });
    final order = ref.watch(activeOrderProvider).value;
    if (order == null) return const SizedBox.shrink();
    final s = AppStrings.of(context);
    final theme = Theme.of(context);
    final waits = order.customerStatus == actionRequired;
    final window = order.deliveryWindow;
    final step = orderStep(order.customerStatus);
    final arrival = step == null
        ? null
        : arrivalText(
                context,
                fromMinutes: order.arrival?.fromMinutes,
                toMinutes: order.arrival?.toMinutes,
                earliest: order.arrival?.earliest,
                latest: order.arrival?.latest,
                late: order.arrival?.isLate,
              ) ??
              readyAroundText(context, order.readyAround);
    return Appear(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
        child: Card(
          key: const Key('active-order'),
          margin: EdgeInsets.zero,
          clipBehavior: Clip.antiAlias,
          child: InkWell(
            onTap: () async {
              await context.push(Routes.order(order.id));
              if (context.mounted) ref.invalidate(activeOrderProvider);
            },
            child: Padding(
              padding: const EdgeInsets.all(WasselSpace.s4),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Row(
                    children: [
                      if (waits)
                        Icon(
                          Icons.error_rounded,
                          key: const Key('active-order-action-required'),
                          size: 40,
                          color: toneColors(context, Tone.waiting).foreground,
                        )
                      else
                        StoreLogo(
                          url: order.storeLogoUrl,
                          iconKey: order.storeIcon,
                        ),
                      const SizedBox(width: WasselSpace.s3),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              '${s.activeOrder} · ${localizedName(s, order.storeName, order.storeNameAr)}',
                              style: theme.textTheme.bodySmall?.copyWith(
                                color: theme.colorScheme.onSurfaceVariant,
                              ),
                            ),
                            Text(
                              orderStatusText(
                                s,
                                order.customerStatus,
                                localDate: window?.localDate,
                                localStart: window?.localStart,
                                localEnd: window?.localEnd,
                              ),
                              style: theme.textTheme.titleMedium,
                            ),
                            if (arrival != null)
                              Text(arrival, style: theme.textTheme.bodySmall),
                          ],
                        ),
                      ),
                      const Icon(Icons.chevron_right),
                    ],
                  ),
                  if (step != null) ...[
                    const SizedBox(height: WasselSpace.s3),
                    JourneyTrack(
                      stops: orderStops(s),
                      step: step,
                      live: order.customerStatus != 'SCHEDULED',
                      showLabels: false,
                    ),
                  ],
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
