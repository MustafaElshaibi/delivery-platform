import 'dart:async';

import 'package:dp_api_client/dp_api_client.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/providers.dart';
import '../../core/routing/gate.dart';
import '../../shared/widgets/async_view.dart';
import 'notification_repository.dart';

/// What happened to the customer's orders (T-NOTIFY-001), newest first. Types this version does
/// not know are skipped. Opening one marks it read and goes to its order, support ticket or courier
/// application.
class NotificationsScreen extends ConsumerWidget {
  const NotificationsScreen({super.key});

  /// Takes the container, not the screen's `ref`: the screen can be gone when a mark-as-read
  /// call ends, and the counts must still be read again.
  Future<void> _refresh(ProviderContainer providers) async {
    providers
      ..invalidate(unreadCountProvider)
      ..invalidate(notificationsProvider);
    await providers.read(notificationsProvider.future);
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context);
    final page = ref.watch(notificationsProvider);
    final anyUnread = (page.value?.unreadCount ?? 0) > 0;
    return Scaffold(
      appBar: AppBar(
        title: Text(s.notifications),
        actions: [
          if (anyUnread)
            TextButton(
              onPressed: () async {
                final providers = ProviderScope.containerOf(context);
                await ref
                    .read(notificationRepositoryProvider)
                    .markAllRead()
                    .catchError((Object _) {});
                await _refresh(providers);
              },
              child: Text(s.markAllRead),
            ),
        ],
      ),
      body: AsyncView(
        value: page,
        onRetry: () => ref.invalidate(notificationsProvider),
        data: (p) {
          final shown = [
            for (final n in p.items)
              if (s.notificationText(n.type) != null) n,
          ];
          if (shown.isEmpty) return EmptyPanel(message: s.noNotifications);
          return RefreshIndicator(
            onRefresh: () => _refresh(ProviderScope.containerOf(context)),
            child: ListView.separated(
              itemCount: shown.length,
              separatorBuilder: (_, _) => const Divider(height: 1),
              itemBuilder: (_, i) => _NotificationTile(
                notification: shown[i],
                onOpen: () => _open(context, ref, shown[i]),
              ),
            ),
          );
        },
      ),
    );
  }

  void _open(BuildContext context, WidgetRef ref, NotificationDto n) {
    if (n.readAt == null) {
      final providers = ProviderScope.containerOf(context);
      unawaited(
        ref
            .read(notificationRepositoryProvider)
            .markRead(n.id)
            .then((_) => _refresh(providers))
            .catchError((Object _) {}),
      );
    }
    final ticketId = n.data['ticketId'];
    if (ticketId != null) {
      unawaited(context.push(Routes.ticket(ticketId)));
      return;
    }
    if (n.type.startsWith('COURIER_')) {
      unawaited(context.push(Routes.courierApplication));
      return;
    }
    if (n.type.startsWith('MERCHANT_APPLICATION_')) {
      unawaited(context.push(Routes.merchantApplication));
      return;
    }
    final orderId = n.data['orderId'];
    if (orderId == null) return;
    unawaited(
      context.push(
        n.type == 'DELIVERY_COURIER_MESSAGE'
            ? Routes.orderChat(orderId)
            : Routes.order(orderId),
      ),
    );
  }
}

class _NotificationTile extends StatelessWidget {
  const _NotificationTile({required this.notification, required this.onOpen});

  final NotificationDto notification;
  final VoidCallback onOpen;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final loc = MaterialLocalizations.of(context);
    final unread = notification.readAt == null;
    final at = notification.createdAt.toLocal();
    final when =
        '${loc.formatShortMonthDay(at)} ${loc.formatTimeOfDay(TimeOfDay.fromDateTime(at))}';
    return ListTile(
      key: ValueKey('notification-${notification.id}'),
      leading: Icon(
        unread ? Icons.circle : Icons.circle_outlined,
        size: 12,
        color: unread ? Theme.of(context).colorScheme.primary : null,
        semanticLabel: null,
      ),
      title: Text(
        s.notificationText(notification.type)!,
        style: unread ? const TextStyle(fontWeight: FontWeight.bold) : null,
      ),
      subtitle: Text(when),
      onTap: onOpen,
    );
  }
}

/// The app bar bell with the unread count; hidden count when unknown.
class NotificationsBell extends ConsumerWidget {
  const NotificationsBell({super.key, this.color});

  final Color? color;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context);
    final count = ref.watch(unreadCountProvider).value ?? 0;
    return IconButton(
      key: const ValueKey('notifications-bell'),
      tooltip: s.notifications,
      color: color,
      icon: Badge(
        isLabelVisible: count > 0,
        label: Text(count > 99 ? '99+' : '$count'),
        child: const Icon(Icons.notifications_outlined),
      ),
      onPressed: () {
        final push = ref.read(pushProvider);
        if (push != null) unawaited(push.requestPermissionOnce());
        context.push(Routes.notifications);
      },
    );
  }
}
