import 'dart:async';

import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/push.dart';
import 'package:flutter/widgets.dart' show AppLifecycleListener;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../features/cash/cash_repository.dart';
import '../../features/jobs/job_controller.dart';
import '../../features/notifications/notification_repository.dart';
import '../../features/work/duty_controller.dart';
import '../providers.dart';
import 'gate.dart';

/// Opens what a tapped notification is about once the courier is signed in, and refreshes what
/// a push that arrives in front concerns (T-MOBILE-013). No notification is shown then: the
/// job screen rings for a new offer itself.
void wirePush(Ref ref, GoRouter router, PushController push) {
  var disposed = false;

  /// The screen on top (a pushed one leaves the router's base address unchanged).
  String top() {
    final matches = router.routerDelegate.currentConfiguration;
    return matches.isEmpty ? '' : matches.last.matchedLocation;
  }

  bool ready() {
    final path = top();
    return ref.read(sessionStateProvider).value is SignedIn &&
        ref.read(dutyProvider).hasValue &&
        path.isNotEmpty &&
        path != Routes.splash &&
        path != Routes.secondFactor &&
        !Routes.public.contains(path);
  }

  void refresh() {
    if (ref.read(sessionStateProvider).value is! SignedIn) return;
    ref
      ..invalidate(unreadCountProvider)
      ..invalidate(notificationsProvider)
      ..invalidate(myCashProvider);
    unawaited(ref.read(jobProvider.notifier).refresh());
  }

  void open(PushTarget target) {
    void show(String location) {
      if (top() != location) unawaited(router.push(location));
    }

    refresh();
    switch (target) {
      case OfferTarget() || DeliveryTarget():
        router.go(Routes.work);
      case DeliveryChatTarget(:final deliveryId):
        show(Routes.chat(deliveryId));
      case TicketTarget(:final ticketId):
        show(Routes.ticket(ticketId));
      case CashHandInTarget():
        show(Routes.cash);
      case ClaimsTarget():
        show(Routes.claims);
      // Nothing of these has a screen of its own in the courier app.
      case OrderTarget() ||
          OrderChatTarget() ||
          CourierApplicationTarget() ||
          MerchantApplicationTarget() ||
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
  final received = push.received.listen((_) => refresh());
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
