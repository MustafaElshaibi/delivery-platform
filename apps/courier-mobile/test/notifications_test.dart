import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/courier_api.dart';

/// T-NOTIFY-001 in the courier app: the bell counts unread notifications, the list shows the
/// courier's types (skipping unknown ones), opening one marks it read and returns to the work
/// screen, and a live `notification.created` for this app refreshes the bell and the delivery.
void main() {
  Finder badge(String label) => find.descendant(
    of: find.byKey(const ValueKey('notifications-bell')),
    matching: find.text(label),
  );

  void scripted(CourierApi api) => api.notifications.addAll([
    CourierApi.notification('n3', 'DELIVERY_HANDOVER_CONFIRMED'),
    CourierApi.notification('n2', 'SOMETHING_NEW_IN_A_LATER_VERSION'),
    CourierApi.notification('n1', 'DELIVERY_ASSIGNED', read: true),
  ]);

  testWidgets('the bell counts unread notifications', (tester) async {
    await launch(tester, before: scripted);
    // n2 is unknown to this version but still unread on the server.
    expect(badge('2'), findsOneWidget);
  });

  testWidgets('the list shows known types newest first and skips unknown ones', (
    tester,
  ) async {
    await launch(tester, before: scripted);
    await tapKey(tester, 'notifications-bell');

    expect(find.text(ar.notifications), findsWidgets);
    expect(
      find.text(ar.notificationText('DELIVERY_HANDOVER_CONFIRMED')!),
      findsOneWidget,
    );
    expect(
      find.text(ar.notificationText('DELIVERY_ASSIGNED')!),
      findsOneWidget,
    );
    expect(find.byKey(const ValueKey('notification-n2')), findsNothing);
    // Every type the API sends to the courier app has a text in both languages.
    for (final type in [
      'DELIVERY_ASSIGNED',
      'DELIVERY_HANDOVER_CONFIRMED',
      'DELIVERY_CANCELLED',
    ]) {
      expect(ar.notificationText(type), isNotNull, reason: type);
      expect(en.notificationText(type), isNotNull, reason: type);
    }
    final newest = tester.getTopLeft(
      find.byKey(const ValueKey('notification-n3')),
    );
    final oldest = tester.getTopLeft(
      find.byKey(const ValueKey('notification-n1')),
    );
    expect(newest.dy, lessThan(oldest.dy));
  });

  testWidgets('opening one marks it read and goes back to the work screen', (
    tester,
  ) async {
    final (backend, api, _) = await launch(tester, before: scripted);
    await tapKey(tester, 'notifications-bell');
    await tapKey(tester, 'notification-n3');

    expect(
      backend.requests.where(
        (r) => r.path == '/api/v1/me/notifications/n3/read',
      ),
      hasLength(1),
    );
    expect(api.notifications.first['readAt'], isNotNull);
    expect(find.byKey(const ValueKey('notifications-bell')), findsOneWidget);
    expect(find.byKey(const ValueKey('notification-n3')), findsNothing);
  });

  testWidgets('mark all read clears the count', (tester) async {
    final (_, api, _) = await launch(tester, before: scripted);
    await tapKey(tester, 'notifications-bell');
    await tapKey(tester, 'mark-all-read');

    expect(api.unreadNotifications, 0);
    expect(find.byKey(const Key('mark-all-read')), findsNothing);
  });

  testWidgets('no notifications: an empty panel', (tester) async {
    await launch(tester);
    await tapKey(tester, 'notifications-bell');
    expect(find.text(ar.noNotifications), findsOneWidget);
  });

  testWidgets(
    'a live notification for this app updates the bell and refetches the delivery',
    (tester) async {
      final (_, api, _) = await launch(
        tester,
        before: (api) => api
          ..availability = 'AVAILABLE'
          ..deliveryStatus = 'EN_ROUTE'
          ..pinRequired = true
          ..handoverState = 'LOCKED'
          ..pinAttemptsLeft = 0,
      );
      await tester.runAsync(realtime.connect);
      await settle(tester);
      expect(badge('1'), findsNothing);
      final deliveryFetches = api.jobLog
          .where((e) => e == 'GET delivery')
          .length;

      // Support confirms the handover while the courier waits at the door.
      api
        ..handoverState = 'CONFIRMED'
        ..notifications.insert(
          0,
          CourierApi.notification('n3', 'DELIVERY_HANDOVER_CONFIRMED'),
        );
      realtime.emit('notification.created', {
        'notificationId': 'n3',
        'app': 'COURIER_APP',
        'type': 'DELIVERY_HANDOVER_CONFIRMED',
      });
      await settle(tester);

      expect(badge('1'), findsOneWidget);
      expect(
        api.jobLog.where((e) => e == 'GET delivery').length,
        greaterThan(deliveryFetches),
      );
      await tapKey(tester, 'delivery-next');
      expect(find.byKey(const Key('pin-by-support')), findsOneWidget);
    },
  );

  testWidgets("another app's notification changes nothing here", (
    tester,
  ) async {
    final (backend, _, _) = await launch(tester);
    await tester.runAsync(realtime.connect);
    await settle(tester);
    int counts() => backend.requests
        .where((r) => r.path == '/api/v1/me/notifications/unread-count')
        .length;
    final before = counts();

    realtime.emit('notification.created', {
      'notificationId': 'x',
      'app': 'CUSTOMER_APP',
      'type': 'ORDER_ACCEPTED',
    });
    await settle(tester);

    expect(counts(), before);
  });
}
