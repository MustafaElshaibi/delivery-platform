import 'dart:async';

import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/push.dart';
import 'package:flutter/widgets.dart' show AppLifecycleListener;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../features/notifications/notification_repository.dart';
import '../../features/orders/order_courier.dart';
import '../../features/orders/order_screens.dart';
import '../providers.dart';
import 'gate.dart';

/// Opens what a tapped notification is about once the customer is signed in, and refreshes what
/// a push that arrives in front concerns (T-MOBILE-013). No notification is shown then.
void wirePush(Ref ref, GoRouter router, PushController push) {
  var disposed = false;

  /// The screen on top (a pushed one leaves the router's base address unchanged).
  String top() {
    final matches = router.routerDelegate.currentConfiguration;
    return matches.isEmpty ? '' : matches.last.matchedLocation;
  }

  bool ready() {
    final path = top();
    final profile = profileStatusOf(ref.read(profileProvider));
    return ref.read(sessionStateProvider).value is SignedIn &&
        (profile == ProfileStatus.ready ||
            profile == ProfileStatus.unverified) &&
        path.isNotEmpty &&
        path != Routes.splash &&
        path != Routes.secondFactor &&
        path != Routes.verifyPhone &&
        !Routes.public.contains(path);
  }

  void refresh(String? orderId) {
    ref
      ..invalidate(unreadCountProvider)
      ..invalidate(notificationsProvider)
      ..invalidate(ordersProvider);
    if (orderId != null) {
      ref
        ..invalidate(orderProvider(orderId))
        ..invalidate(orderCourierProvider(orderId));
    }
  }

  void open(PushTarget target) {
    void show(String location) {
      if (top() != location) unawaited(router.push(location));
    }

    refresh(switch (target) {
      OrderTarget(:final orderId) || OrderChatTarget(:final orderId) => orderId,
      _ => null,
    });
    switch (target) {
      case OrderTarget(:final orderId):
        show(Routes.order(orderId));
      case OrderChatTarget(:final orderId):
        show(Routes.orderChat(orderId));
      case TicketTarget(:final ticketId):
        show(Routes.ticket(ticketId));
      case CourierApplicationTarget():
        show(Routes.courierApplication);
      case MerchantApplicationTarget():
        show(Routes.merchantApplication);
      // Courier things have no screen here.
      case DeliveryTarget() ||
          DeliveryChatTarget() ||
          OfferTarget() ||
          CashHandInTarget() ||
          ClaimsTarget() ||
          NotificationsTarget():
        show(Routes.notifications);
    }
  }

  // Later than the change that asked: the router may still be redirecting.
  void deliver() => scheduleMicrotask(() {
    if (disposed) return;
    final target = push.pending.value;
    if (target == null || !ready()) return;
    push.pending.value = null;
    open(target);
  });

  push.pending.addListener(deliver);
  router.routerDelegate.addListener(deliver);
  final received = push.received.listen((data) {
    if (ref.read(sessionStateProvider).value is SignedIn) {
      refresh(pushId(data, 'orderId'));
    }
  });
  final lifecycle = AppLifecycleListener(
    onResume: () => unawaited(push.sync()),
  );
  deliver();
  ref.onDispose(() {
    disposed = true;
    push.pending.removeListener(deliver);
    router.routerDelegate.removeListener(deliver);
    lifecycle.dispose();
    unawaited(received.cancel());
  });
}
