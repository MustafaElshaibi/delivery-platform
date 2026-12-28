import 'dart:async';

import 'package:dp_customer/app.dart';
import 'package:dp_customer/core/providers.dart';
import 'package:dp_customer/core/routing/gate.dart';
import 'package:dp_customer/core/routing/router.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/push.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'support/harness.dart';
import 'support/shop_api.dart';

/// T-MOBILE-013 in the customer app: taps on notifications, when the permission is asked, and a
/// build without Firebase settings.
const id = '0b7c8a52-4d5e-4f60-8a71-000000000001';

void main() {
  late FakePushMessaging messaging;
  late PushController push;

  Future<FakeBackend> start(
    WidgetTester tester, {
    bool signedIn = true,
    bool allow = true,
    Map<String, Object?>? first,
    void Function(ShopApi api)? before,
  }) async {
    final backend = FakeBackend(refreshDelay: Duration.zero);
    final shop = ShopApi(backend);
    before?.call(shop);
    FakeDeviceTokens(backend);
    messaging = FakePushMessaging()
      ..first = first
      ..allow = allow;
    await launch(
      tester,
      backend: backend,
      store: signedIn ? signedInStore() : null,
      overrides: [
        pushProvider.overrideWith((ref) {
          push = PushController(
            messaging: messaging,
            api: ref.watch(mobileApiProvider),
            stores: PushStores(
              registration: MemoryValueStore(),
              pendingDelete: MemoryValueStore(),
              asked: MemoryValueStore(),
            ),
            notices: FakeNotices(),
            languageCode: () => 'ar',
          );
          unawaited(push.start());
          return push;
        }),
      ],
    );
    await settle(tester);
    return backend;
  }

  /// The screen on top.
  String location(WidgetTester tester) =>
      ProviderScope.containerOf(tester.element(find.byType(CustomerApp)))
          .read(routerProvider)
          .routerDelegate
          .currentConfiguration
          .last
          .matchedLocation;

  final targets = <Map<String, Object?>, String>{
    {'type': 'ORDER_ON_THE_WAY', 'orderId': id}: Routes.order(id),
    {'type': 'DELIVERY_COURIER_MESSAGE', 'orderId': id}: Routes.orderChat(id),
    {'type': 'SUPPORT_TICKET_RESOLVED', 'ticketId': id}: Routes.ticket(id),
    {'type': 'COURIER_APPLICATION_APPROVED'}: Routes.courierApplication,
    {'type': 'MERCHANT_APPLICATION_APPROVED'}: Routes.merchantApplication,
    {'type': 'DELIVERY_OFFER', 'offerId': id}: Routes.notifications,
    {'type': 'SOMETHING_ELSE'}: Routes.notifications,
    {'type': 'ORDER_ACCEPTED', 'orderId': '../addresses'}: Routes.notifications,
  };

  for (final MapEntry(key: data, value: path) in targets.entries) {
    testWidgets('closed: ${data['type']} opens $path', (tester) async {
      await start(tester, first: data);
      expect(location(tester), path);
    });

    testWidgets('in the background: ${data['type']} opens $path', (
      tester,
    ) async {
      await start(tester);
      messaging.taps.add(data);
      await settle(tester);
      expect(location(tester), path);
    });
  }

  testWidgets('tapped while signed out: waits for the sign-in', (tester) async {
    await start(
      tester,
      signedIn: false,
      first: {'type': 'ORDER_ACCEPTED', 'orderId': id},
    );
    expect(location(tester), Routes.signIn);
    expect(push.pending.value, const OrderTarget(id));
  });

  testWidgets('in front: nothing opens and the order is read again', (
    tester,
  ) async {
    final backend = await start(tester);
    int counts() =>
        sent(backend, '/api/v1/me/notifications/unread-count').length;
    final before = counts();
    messaging.inFront.add({'type': 'ORDER_DELIVERED', 'orderId': id});
    await settle(tester);

    expect(location(tester), Routes.home);
    expect(counts(), greaterThan(before));
  });

  testWidgets(
    'asks for permission on opening notifications, once, not before',
    (tester) async {
      await start(tester, allow: false);
      expect(messaging.permissionRequests, 0);

      await tapKey(tester, 'notifications-bell');
      expect(messaging.permissionRequests, 1);
      // Refused: the list opens all the same.
      expect(location(tester), Routes.notifications);

      final container = ProviderScope.containerOf(
        tester.element(find.byType(CustomerApp)),
      );
      container.read(routerProvider).go(Routes.home);
      await settle(tester);
      await tapKey(tester, 'notifications-bell');
      expect(messaging.permissionRequests, 1);
    },
  );

  testWidgets('asks for permission after an order is placed, and a refusal '
      'changes nothing', (tester) async {
    final backend = await start(
      tester,
      allow: false,
      before: (api) => api
        ..cartStoreId = ShopApi.storeId
        ..cartItems.add({
          'id': 'item-1',
          'productId': ShopApi.productId,
          'variantId': null,
          'optionIds': [ShopApi.optionSpicy],
          'quantity': 1,
        }),
    );
    await tapText(tester, ar.viewCart(1));
    await tapKey(tester, 'checkout');
    expect(messaging.permissionRequests, 0);

    await tapText(tester, ar.placeOrder);

    expect(sent(backend, '/api/v1/orders', method: 'POST'), hasLength(1));
    expect(find.text(ar.orderPlacedTitle), findsOneWidget);
    expect(messaging.permissionRequests, 1);
  });

  testWidgets('without Firebase settings no device is registered', (
    tester,
  ) async {
    final backend = await launch(tester, store: signedInStore());
    expect(
      backend.requests.where((r) => r.path.contains('device-tokens')),
      isEmpty,
    );
  });
}
