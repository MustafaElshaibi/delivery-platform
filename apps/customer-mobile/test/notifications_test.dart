import 'package:dp_customer/app.dart';
import 'package:dp_customer/core/routing/gate.dart';
import 'package:dp_customer/core/routing/router.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/harness.dart';
import 'support/shop_api.dart';

/// T-NOTIFY-001 in the customer app: the bell shows the unread count, the list renders known
/// types (skipping unknown ones), opening one marks it read and shows its order, and a live
/// `notification.created` for this app refreshes the count.
void main() {
  const orderId = 'order-1';

  Map<String, Object?> notification(
    String id,
    String type, {
    bool read = false,
    Map<String, String>? data,
  }) => {
    'id': id,
    'type': type,
    'data': data ?? {'orderId': orderId},
    'createdAt': '2026-11-27T10:00:00.000Z',
    'readAt': read ? '2026-11-27T10:05:00.000Z' : null,
  };

  /// A scripted notification store: list, unread count, mark read, read all.
  (FakeBackend, List<Map<String, Object?>>) scripted() {
    final backend = FakeBackend(refreshDelay: Duration.zero);
    ShopApi(backend);
    final items = <Map<String, Object?>>[
      notification('n3', 'ORDER_ON_THE_WAY'),
      notification('n2', 'SOMETHING_NEW_IN_A_LATER_VERSION'),
      notification('n1', 'ORDER_ACCEPTED', read: true),
    ];
    int unread() => items.where((n) => n['readAt'] == null).length;
    final o = backend.overrides;
    o['/api/v1/me/notifications'] = (_) => reply(
      200,
      ok({'items': items, 'nextCursor': null, 'unreadCount': unread()}),
    );
    o['/api/v1/me/notifications/unread-count'] = (_) =>
        reply(200, ok({'count': unread()}));
    o['/api/v1/me/notifications/read-all'] = (_) {
      final n = unread();
      for (final i in items) {
        i['readAt'] ??= '2026-11-27T11:00:00.000Z';
      }
      return reply(200, ok({'updated': n}));
    };
    for (final id in ['n1', 'n2', 'n3']) {
      o['/api/v1/me/notifications/$id/read'] = (_) {
        final n = items.firstWhere((i) => i['id'] == id);
        n['readAt'] ??= '2026-11-27T11:00:00.000Z';
        return reply(200, ok(n));
      };
    }
    o['/api/v1/orders/$orderId'] = (_) =>
        reply(200, ok(ShopApi.order(orderId)));
    return (backend, items);
  }

  Finder badge(String label) => find.descendant(
    of: find.byKey(const ValueKey('notifications-bell')),
    matching: find.text(label),
  );

  testWidgets('the bell counts unread notifications', (tester) async {
    final (backend, _) = scripted();
    await launch(tester, backend: backend, store: signedInStore());
    // n2 is unknown to this version but still unread on the server.
    expect(badge('2'), findsOneWidget);
  });

  testWidgets(
    'the list shows known types newest first and skips unknown ones',
    (tester) async {
      final (backend, _) = scripted();
      await launch(tester, backend: backend, store: signedInStore());
      await tester.tap(find.byKey(const ValueKey('notifications-bell')));
      await settle(tester);

      final onTheWay = ar.notificationText('ORDER_ON_THE_WAY')!;
      final accepted = ar.notificationText('ORDER_ACCEPTED')!;
      expect(find.text(onTheWay), findsOneWidget);
      expect(find.text(accepted), findsOneWidget);
      expect(find.byKey(const ValueKey('notification-n2')), findsNothing);
      expect(
        tester.getTopLeft(find.text(onTheWay)).dy,
        lessThan(tester.getTopLeft(find.text(accepted)).dy),
      );
    },
  );

  testWidgets('opening one marks it read and shows its order', (tester) async {
    final (backend, items) = scripted();
    await launch(tester, backend: backend, store: signedInStore());
    await tester.tap(find.byKey(const ValueKey('notifications-bell')));
    await settle(tester);

    await tester.tap(find.byKey(const ValueKey('notification-n3')));
    await settle(tester);

    expect(
      backend.requests.where(
        (r) => r.method == 'POST' && r.path.endsWith('/n3/read'),
      ),
      hasLength(1),
    );
    expect(items.first['readAt'], isNotNull);
    final container = ProviderScope.containerOf(
      tester.element(find.byType(CustomerApp)),
    );
    expect(
      container.read(routerProvider).state.matchedLocation,
      Routes.order(orderId),
    );
  });

  for (final type in [
    'COURIER_APPLICATION_APPROVED',
    'COURIER_APPLICATION_REJECTED',
    'COURIER_SUSPENDED',
    'COURIER_REINSTATED',
  ]) {
    testWidgets('$type is shown and opens the courier application', (
      tester,
    ) async {
      final (backend, items) = scripted();
      items.insert(0, notification('n4', type, data: {}));
      await launch(tester, backend: backend, store: signedInStore());
      await tester.tap(find.byKey(const ValueKey('notifications-bell')));
      await settle(tester);
      expect(find.text(ar.notificationText(type)!), findsOneWidget);

      await tester.tap(find.byKey(const ValueKey('notification-n4')));
      await settle(tester);

      final container = ProviderScope.containerOf(
        tester.element(find.byType(CustomerApp)),
      );
      expect(
        container.read(routerProvider).state.matchedLocation,
        Routes.courierApplication,
      );
    });
  }

  testWidgets('mark all as read clears the count', (tester) async {
    final (backend, _) = scripted();
    await launch(tester, backend: backend, store: signedInStore());
    await tester.tap(find.byKey(const ValueKey('notifications-bell')));
    await settle(tester);

    await tester.tap(find.text(ar.markAllRead));
    await settle(tester);

    expect(find.text(ar.markAllRead), findsNothing);
    ProviderScope.containerOf(tester.element(find.byType(CustomerApp)))
        .read(routerProvider)
        .pop();
    await settle(tester);
    expect(badge('2'), findsNothing);
  });

  testWidgets(
    'a live notification for this app refreshes the count; another app\'s does not',
    (tester) async {
      final (backend, items) = scripted();
      await launch(tester, backend: backend, store: signedInStore());
      await tester.runAsync(realtime.connect);
      await settle(tester);
      int countFetches() => backend.requests
          .where((r) => r.path == '/api/v1/me/notifications/unread-count')
          .length;

      items.insert(0, notification('n4', 'ORDER_DELIVERED'));
      final before = countFetches();
      realtime.emit('notification.created', {
        'notificationId': 'n4',
        'app': 'COURIER_APP',
      });
      await settle(tester);
      expect(countFetches(), before);
      expect(badge('2'), findsOneWidget);

      realtime.emit('notification.created', {
        'notificationId': 'n4',
        'app': 'CUSTOMER_APP',
      });
      await settle(tester);
      expect(countFetches(), greaterThan(before));
      expect(badge('3'), findsOneWidget);
    },
  );
}
