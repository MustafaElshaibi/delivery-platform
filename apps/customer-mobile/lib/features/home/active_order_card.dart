import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart' show RealtimeStatus;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../later/order_window_card.dart';
import '../../core/providers.dart';
import '../../core/routing/gate.dart';
import '../shop_providers.dart';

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
    final palette = context.palette;
    final waits = order.customerStatus == actionRequired;
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
      child: Material(
        key: const Key('active-order'),
        color: palette.deep,
        borderRadius: BorderRadius.circular(WasselRadius.card),
        clipBehavior: Clip.antiAlias,
        child: ListTile(
          iconColor: palette.onDeep,
          textColor: palette.onDeep,
          leading: waits
              ? const Icon(
                  Icons.error_rounded,
                  key: Key('active-order-action-required'),
                  size: 32,
                )
              : const Icon(Icons.delivery_dining_rounded, size: 32),
          title: Text(
            s.activeOrder,
            style: theme.textTheme.titleMedium?.copyWith(color: palette.onDeep),
          ),
          subtitle: Text(
            '${order.storeName} · ${orderStatusText(s, order.customerStatus, localDate: order.deliveryWindow?.localDate, localStart: order.deliveryWindow?.localStart, localEnd: order.deliveryWindow?.localEnd)}',
            style: waits ? const TextStyle(fontWeight: FontWeight.bold) : null,
          ),
          trailing: const Icon(Icons.chevron_right),
          onTap: () async {
            await context.push(Routes.order(order.id));
            if (context.mounted) ref.invalidate(activeOrderProvider);
          },
        ),
      ),
    );
  }
}
