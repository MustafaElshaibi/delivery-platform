import 'package:dp_mobile_core/dp_mobile_core.dart' show RealtimeStatus;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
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
    final waits = order.customerStatus == actionRequired;
    return Card(
      key: const Key('active-order'),
      margin: const EdgeInsets.fromLTRB(12, 4, 12, 4),
      child: ListTile(
        leading: waits
            ? Icon(
                Icons.error_outline,
                key: const Key('active-order-action-required'),
                color: Theme.of(context).colorScheme.error,
              )
            : const Icon(Icons.delivery_dining),
        title: Text(s.activeOrder),
        subtitle: Text(
          '${order.storeName} · ${s.orderStatus(order.customerStatus)}',
          style: waits ? const TextStyle(fontWeight: FontWeight.bold) : null,
        ),
        trailing: const Icon(Icons.chevron_right),
        onTap: () async {
          await context.push(Routes.order(order.id));
          if (context.mounted) ref.invalidate(activeOrderProvider);
        },
      ),
    );
  }
}
