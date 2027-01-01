import 'package:dp_customer/app.dart';
import 'package:dp_customer/core/routing/gate.dart';
import 'package:dp_customer/core/routing/router.dart';
import 'package:dp_customer/features/orders/arrival_time.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/harness.dart';
import 'support/shop_api.dart';

/// D-175: the arrival time on store cards, the store page, at checkout and on an order.
void main() {
  const range = {'fromMinutes': 35, 'toMinutes': 45};
  const waiting = {...range, 'earliest': null, 'latest': null, 'isLate': false};
  const accepted = {
    ...range,
    'earliest': '2026-11-27T10:35:00.000Z',
    'latest': '2026-11-27T10:45:00.000Z',
    'isLate': false,
  };
  late FakeBackend backend;

  Future<void> start(
    WidgetTester tester, {
    Locale locale = const Locale('en'),
    Size size = const Size(400, 1600),
    double text = 1,
    void Function(ShopApi api)? before,
  }) async {
    tester.view.physicalSize = size;
    tester.view.devicePixelRatio = 1;
    tester.platformDispatcher.textScaleFactorTestValue = text;
    addTearDown(tester.view.reset);
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    backend = FakeBackend(refreshDelay: Duration.zero);
    final api = ShopApi(backend);
    before?.call(api);
    await launch(
      tester,
      backend: backend,
      store: signedInStore(),
      locale: locale,
    );
  }

  Future<void> go(WidgetTester tester, String route) async {
    ProviderScope.containerOf(tester.element(find.byType(CustomerApp)))
        .read(routerProvider)
        .go(route);
    await settle(tester);
  }

  void storeWith(Object? arrival) =>
      backend.overrides['/api/v1/stores/${ShopApi.storeId}'] = (_) => reply(
        200,
        ok({...ShopApi.store(ShopApi.storeId), 'arrival': arrival}),
      );

  Map<String, Object?> order(
    String status,
    String customerStatus,
    Object? arrival,
  ) => {
    ...ShopApi.order('order-1'),
    'status': status,
    'customerStatus': customerStatus,
    'arrival': arrival,
  };

  Future<String> lineOf(WidgetTester tester, Map<String, Object?> o) async {
    await start(
      tester,
      before: (_) =>
          backend.overrides['/api/v1/orders/order-1'] = (_) =>
              reply(200, ok(o)),
    );
    await go(tester, Routes.order('order-1'));
    return tester.widget<Text>(find.byKey(const Key('order-arrival'))).data!;
  }

  testWidgets(
    'the store page asks for the delivery address and shows a range',
    (tester) async {
      await start(tester, before: (_) => storeWith(range));
      await go(tester, Routes.store(ShopApi.storeId));
      final asked = sent(backend, '/api/v1/stores/${ShopApi.storeId}').last;
      expect(asked.queryParameters['lat'], isNotNull);
      expect(asked.queryParameters['lng'], isNotNull);
      expect(find.text('\u206635–45\u2069 min'), findsOneWidget);
    },
  );

  testWidgets('without an arrival time the card says it is preparation', (
    tester,
  ) async {
    await start(tester);
    await go(tester, Routes.store(ShopApi.storeId));
    expect(find.text('Prep 20 min'), findsOneWidget);
  });

  testWidgets('before the store accepts it counts from there', (tester) async {
    expect(
      await lineOf(tester, order('PLACED', 'WAITING_FOR_STORE', waiting)),
      'Arrives \u206635–45\u2069 min after the store accepts',
    );
  });

  testWidgets('then it is two times, and says when it is late', (tester) async {
    expect(
      await lineOf(tester, order('PREPARING', 'BEING_PREPARED', accepted)),
      matches(r'^Arrives between .+:35.+ and .+:45'),
    );
  });

  testWidgets('a late order says so', (tester) async {
    expect(
      await lineOf(
        tester,
        order('READY', 'ON_THE_WAY', {...accepted, 'isLate': true}),
      ),
      matches(r'^Your order is running late\. It was expected by .+:45'),
    );
  });

  testWidgets(
    'checkout says it before the order is sent, and fits large text',
    (tester) async {
      await start(
        tester,
        locale: const Locale('ar'),
        size: const Size(320, 568),
        text: 2,
        before: (api) {
          api
            ..cartStoreId = ShopApi.storeId
            ..cartItems.add({
              'id': 'item-1',
              'productId': ShopApi.productId,
              'variantId': null,
              'optionIds': [ShopApi.optionSpicy],
              'quantity': 1,
            });
          backend.overrides['/api/v1/checkout/quote'] = (_) =>
              reply(201, ok({...ShopApi.quote('quote-1'), 'arrival': range}));
        },
      );
      await go(tester, Routes.checkout);
      await tester.scrollUntilVisible(
        find.byKey(const Key('checkout-arrival')),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      expect(
        find.text(ArrivalStrings.ar.afterAccepting(35, 45)),
        findsOneWidget,
      );
      expect(tester.takeException(), isNull);
    },
  );
}
