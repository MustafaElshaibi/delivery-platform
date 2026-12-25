import 'package:dio/dio.dart';
import 'package:dp_customer/app.dart';
import 'package:dp_customer/core/routing/gate.dart';
import 'package:dp_customer/core/routing/router.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/harness.dart';
import 'support/shop_api.dart';

/// T-ORDER-017 and T-PRICING-006: instructions for the courier at checkout, and the delivery
/// fee on store cards.
void main() {
  const call = Key('instruction-callOnArrival');
  const quiet = Key('instruction-doNotRing');

  void small(WidgetTester tester) {
    tester.view.physicalSize = const Size(320, 568);
    tester.view.devicePixelRatio = 1;
    tester.platformDispatcher.textScaleFactorTestValue = 2;
    addTearDown(tester.view.reset);
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
  }

  Future<void> go(WidgetTester tester, String route) async {
    ProviderScope.containerOf(tester.element(find.byType(CustomerApp)))
        .read(routerProvider)
        .go(route);
    await settle(tester);
  }

  Future<FakeBackend> checkout(
    WidgetTester tester, {
    Locale locale = const Locale('ar'),
  }) async {
    final backend = FakeBackend(refreshDelay: Duration.zero);
    final api = ShopApi(backend);
    api.cartStoreId = ShopApi.storeId;
    api.cartItems.add({
      'id': 'item-1',
      'productId': ShopApi.productId,
      'variantId': null,
      'optionIds': [ShopApi.optionSpicy],
      'quantity': 1,
    });
    await launch(
      tester,
      backend: backend,
      store: signedInStore(),
      locale: locale,
    );
    await go(tester, Routes.checkout);
    return backend;
  }

  Future<void> press(WidgetTester tester, Key key) async {
    await tester.ensureVisible(find.byKey(key));
    await tester.pump();
    await tester.tap(find.byKey(key));
    await settle(tester);
  }

  List<RequestOptions> placed(FakeBackend backend) =>
      sent(backend, '/api/v1/orders', method: 'POST').toList();

  testWidgets('the chosen instructions are sent with the order', (
    tester,
  ) async {
    final backend = await checkout(tester);
    await press(tester, quiet);
    await press(tester, call);
    await tapText(tester, ar.placeOrder);
    expect(body(placed(backend).single)['deliveryInstructions'], [
      'CALL_ON_ARRIVAL',
      'DO_NOT_RING',
    ]);
  });

  testWidgets('nothing is sent when nothing is chosen, or it is taken back', (
    tester,
  ) async {
    final backend = await checkout(tester);
    await press(tester, quiet);
    await press(tester, quiet);
    await tapText(tester, ar.placeOrder);
    expect(body(placed(backend).single)['deliveryInstructions'], isNull);
  });

  testWidgets('after a lost answer: the same choice repeats, another is new', (
    tester,
  ) async {
    final backend = await checkout(tester);
    final place = backend.overrides['/api/v1/orders'];
    backend.overrides['/api/v1/orders'] = (r) => r.method == 'POST'
        ? throw DioException(
            requestOptions: r,
            type: DioExceptionType.connectionError,
          )
        : place!(r);
    await press(tester, quiet);
    await tapText(tester, ar.placeOrder);
    await tapText(tester, ar.placeOrder);
    await press(tester, call);
    await tapText(tester, ar.placeOrder);
    final keys = [
      for (final r in placed(backend)) r.headers['Idempotency-Key'],
    ];
    expect(keys, hasLength(3));
    expect(keys[1], keys[0]);
    expect(keys[2], isNot(keys[0]));
  });

  for (final (language, strings) in [('ar', ar), ('en', en)]) {
    testWidgets('the buttons fit a small screen with large text ($language)', (
      tester,
    ) async {
      small(tester);
      await checkout(tester, locale: Locale(language));
      await tester.scrollUntilVisible(
        find.byKey(quiet),
        100,
        scrollable: find.byType(Scrollable).first,
      );
      await settle(tester);
      expect(find.text(strings.doNotRing), findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  }

  testWidgets('the order says what was asked, and skips an unknown code', (
    tester,
  ) async {
    final backend = FakeBackend(refreshDelay: Duration.zero);
    ShopApi(backend);
    final order = ShopApi.order('order-1');
    (order['address']! as Map<String, Object?>)['deliveryInstructions'] = [
      'DO_NOT_RING',
      'SOMETHING_NEW',
    ];
    backend.overrides['/api/v1/orders/order-1'] = (_) => reply(200, ok(order));
    await launch(
      tester,
      backend: backend,
      store: signedInStore(),
      locale: const Locale('ar'),
    );
    await go(tester, Routes.order('order-1'));
    expect(find.text(ar.doNotRing), findsOneWidget);
    expect(find.textContaining('SOMETHING_NEW'), findsNothing);
  });

  group('delivery fee on a store card', () {
    Future<void> home(
      WidgetTester tester,
      Object? fee, {
      Locale locale = const Locale('ar'),
    }) async {
      final backend = FakeBackend(refreshDelay: Duration.zero);
      ShopApi(backend);
      backend.overrides['/api/v1/stores'] = (_) => reply(
        200,
        ok([
          {
            ...ShopApi.store(ShopApi.storeId),
            'deliveryFeeMinor': fee,
            'minimumOrderMinor': '150000',
          },
        ]),
      );
      await launch(
        tester,
        backend: backend,
        store: signedInStore(),
        locale: locale,
      );
    }

    final fee = find.byKey(const Key('store-delivery-fee'));

    testWidgets('is shown with its currency', (tester) async {
      await home(tester, '50000');
      expect(
        tester.widget<Text>(fee).data,
        ar.deliveryCost('\u2066500.00\u00a0YER\u2069'),
      );
    });

    testWidgets('zero is free delivery', (tester) async {
      await home(tester, '0');
      expect(tester.widget<Text>(fee).data, ar.freeDelivery);
    });

    testWidgets('unknown says nothing', (tester) async {
      await home(tester, null);
      expect(find.text(ar.storeOpen), findsWidgets);
      expect(fee, findsNothing);
    });

    for (final language in ['ar', 'en']) {
      testWidgets('fits a small screen with large text ($language)', (
        tester,
      ) async {
        small(tester);
        await home(tester, '50000', locale: Locale(language));
        await tester.scrollUntilVisible(
          fee,
          100,
          scrollable: find.byType(Scrollable).first,
        );
        expect(tester.takeException(), isNull);
      });
    }
  });
}
