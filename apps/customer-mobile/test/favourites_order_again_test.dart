import 'dart:async';
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:dp_customer/app.dart';
import 'package:dp_customer/core/routing/gate.dart';
import 'package:dp_customer/core/routing/router.dart';
import 'package:dp_customer/features/home/home_screen.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/harness.dart';
import 'support/shop_api.dart';

/// T-MOBILE-011: favourite stores and ordering again, on the real Dio, router and screens against
/// a scripted API.
typedef Handler = FutureOr<ResponseBody> Function(RequestOptions r);

void main() {
  // The real font: the test one is a square per letter, far wider than what a phone shows.
  setUpAll(() async {
    final font = FontLoader(WasselTheme.fontFamily);
    for (final weight in ['Regular', 'Medium', 'SemiBold', 'Bold']) {
      final bytes = File(
        '../../packages/mobile-core/fonts/ReadexPro-$weight.ttf',
      ).readAsBytesSync();
      font.addFont(Future.value(ByteData.sublistView(bytes)));
    }
    await font.load();
  });

  const list = '/api/v1/me/favourite-stores';
  const one = '$list/${ShopApi.storeId}';
  const orderId = 'order-1';
  const again = '/api/v1/orders/$orderId/order-again';

  late FakeBackend backend;
  late ShopApi api;

  /// What the server holds: store id → whether it delivers to the address.
  late Map<String, bool> kept;

  Future<void> open(
    WidgetTester tester, {
    String? at,
    Map<String, bool> favourites = const {},
    String status = 'COMPLETED',
    Handler Function(Handler answer)? intercept,
    Locale locale = const Locale('en'),
  }) async {
    backend = FakeBackend(refreshDelay: Duration.zero);
    api = ShopApi(backend);
    kept = {...favourites};
    backend.overrides[list] = (_) => reply(
      200,
      ok([
        for (final f in kept.entries)
          {
            'store': {...ShopApi.store(f.key), 'opensNext': null},
            'delivers': f.value,
          },
      ]),
    );
    if (intercept != null) {
      backend.overrides[list] = intercept(backend.overrides[list]!);
    }
    backend.overrides[one] = (r) {
      r.method == 'PUT'
          ? kept[ShopApi.storeId] = true
          : kept.remove(ShopApi.storeId);
      return reply(200, ok({'status': 'ok'}));
    };
    final ended = {
      'status': status,
      'customerStatus': status == 'PLACED' ? 'WAITING_FOR_STORE' : 'DELIVERED',
    };
    final order = ShopApi.order(orderId);
    backend.overrides['/api/v1/orders/$orderId'] = (_) =>
        reply(200, ok({...order, ...ended}));
    backend.overrides['/api/v1/orders'] = (_) => reply(
      200,
      ok([
        {
          for (final k in ['id', 'storeId', 'storeName', 'currency'])
            k: order[k],
          ...ended,
          'payableMinor': '260000',
          'confirmedPayableMinor': '260000',
          'createdAt': '2026-11-27T10:00:00.000Z',
        },
      ]),
    );
    await launch(
      tester,
      backend: backend,
      store: signedInStore(),
      locale: locale,
    );
    if (at != null) {
      ProviderScope.containerOf(tester.element(find.byType(CustomerApp)))
          .read(routerProvider)
          .go(at);
      await settle(tester);
    }
  }

  void cartHolds() {
    api.cartStoreId = ShopApi.storeId;
    api.cartItems
      ..clear()
      ..add({
        'id': 'item-1',
        'productId': ShopApi.productId,
        'variantId': null,
        'optionIds': [ShopApi.optionSpicy],
        'quantity': 1,
      });
  }

  /// Answers as the server does: asks before emptying a cart that is in use.
  void serveAgain({List<Object?> skipped = const []}) {
    backend.overrides[again] = (r) {
      if (api.cartItems.isNotEmpty && body(r)['replaceCart'] != true) {
        return reply(409, failure('CART_NOT_EMPTY'));
      }
      cartHolds();
      return reply(200, ok({'cart': api.cart(), 'skipped': skipped}));
    };
  }

  group('favourites', () {
    testWidgets('the heart keeps a store and takes it out', (tester) async {
      await open(tester, at: Routes.store(ShopApi.storeId));
      expect(find.byTooltip(en.favouriteAdd), findsOneWidget);

      await tapKey(tester, 'favourite');
      expect(sent(backend, one, method: 'PUT'), hasLength(1));
      expect(find.byTooltip(en.favouriteRemove), findsOneWidget);

      await tapKey(tester, 'favourite');
      expect(sent(backend, one, method: 'DELETE'), hasLength(1));
      expect(find.byTooltip(en.favouriteAdd), findsOneWidget);
    });

    testWidgets('a refusal is told and the heart stays as it was', (
      tester,
    ) async {
      await open(tester, at: Routes.store(ShopApi.storeId));
      backend.overrides[one] = (_) => reply(422, failure('FAVOURITES_FULL'));
      await tapKey(tester, 'favourite');
      expect(find.text(en.forCode('FAVOURITES_FULL')!), findsOneWidget);
      expect(find.byTooltip(en.favouriteAdd), findsOneWidget);
    });

    testWidgets('an unread list claims nothing; a tap reads it again', (
      tester,
    ) async {
      var failing = true;
      await open(
        tester,
        favourites: {ShopApi.storeId: true},
        at: Routes.store(ShopApi.storeId),
        intercept: (answer) =>
            (r) => failing ? reply(500, failure('INTERNAL_ERROR')) : answer(r),
      );
      failing = false;
      await tapKey(tester, 'favourite');
      expect(sent(backend, one), isEmpty);
      expect(find.byTooltip(en.favouriteRemove), findsOneWidget);
    });

    testWidgets('home shows those that deliver here, and opens one', (
      tester,
    ) async {
      await open(
        tester,
        favourites: {ShopApi.otherStoreId: false, ShopApi.storeId: true},
      );
      // Asked for the delivery address.
      expect(
        sent(backend, list).last.queryParameters,
        containsPair('lat', 12.7797),
      );
      expect(find.text(en.favourites), findsOneWidget);
      expect(
        find.byKey(const Key('favourite-${ShopApi.otherStoreId}')),
        findsNothing,
      );
      await tapKey(tester, 'favourite-${ShopApi.storeId}');
      expect(find.byTooltip(en.favouriteRemove), findsOneWidget);
    });

    testWidgets('home shows nothing without favourites', (tester) async {
      await open(tester);
      expect(find.text(en.favourites), findsNothing);
      expect(find.byType(StoreCard), findsOneWidget);
    });

    testWidgets('the list says which do not deliver here', (tester) async {
      await open(
        tester,
        favourites: {ShopApi.otherStoreId: false, ShopApi.storeId: true},
      );
      await tapKey(tester, 'favourites-all');
      expect(find.byType(StoreCard), findsNWidgets(2));
      expect(find.text(en.favouriteNotHere), findsOneWidget);
    });

    testWidgets('an empty list says how to add one, in Arabic', (tester) async {
      await open(tester, at: Routes.favourites, locale: const Locale('ar'));
      expect(find.text(ar.favouritesEmptyTitle), findsOneWidget);
      expect(find.text(ar.favouritesEmptyBody), findsOneWidget);
    });
  });

  group('order again', () {
    final button = find.byKey(const Key('order-again-$orderId'));

    Future<void> press(WidgetTester tester) async {
      await tester.ensureVisible(button);
      await tester.tap(button);
      await settle(tester);
    }

    testWidgets('fills the cart from the order list and opens it', (
      tester,
    ) async {
      await open(tester, at: Routes.orders);
      serveAgain();
      await press(tester);
      expect(body(sent(backend, again).single), {'replaceCart': false});
      expect(find.text(en.cartTitle), findsOneWidget);
      expect(find.text('Zurbian'), findsOneWidget);
      // Nothing was ordered.
      expect(sent(backend, '/api/v1/orders', method: 'POST'), isEmpty);
    });

    testWidgets('is not offered while the order is on its way', (tester) async {
      await open(tester, at: Routes.orders, status: 'PLACED');
      expect(find.byKey(const Key('order-row-$orderId')), findsOneWidget);
      expect(button, findsNothing);
      await tapKey(tester, 'order-row-$orderId');
      expect(button, findsNothing);
    });

    testWidgets('names what was left out before the cart opens', (
      tester,
    ) async {
      await open(tester, at: Routes.order(orderId), locale: const Locale('ar'));
      serveAgain(
        skipped: [
          {
            'productName': 'Pizza',
            'productNameAr': 'بيتزا',
            'variantName': 'Large',
            'quantity': 2,
            'reason': 'INVALID_SELECTION',
          },
          {
            'productName': 'Tea',
            'productNameAr': null,
            'variantName': null,
            'quantity': 1,
            'reason': 'SOMETHING_NEWER',
          },
        ],
      );
      await press(tester);
      expect(find.text(ar.againSkippedTitle), findsOneWidget);
      expect(find.text('بيتزا · Large'), findsOneWidget);
      expect(
        find.text(ar.againSkippedReason('INVALID_SELECTION')),
        findsOneWidget,
      );
      expect(find.text('Tea'), findsOneWidget);
      expect(find.text(ar.againSkippedReason(null)), findsOneWidget);
      await tapKey(tester, 'again-open-cart');
      expect(find.text(ar.cartTitle), findsOneWidget);
    });

    testWidgets('a long list of left out items fits a small phone', (
      tester,
    ) async {
      tester.view
        ..devicePixelRatio = 1
        ..physicalSize = const Size(320, 568);
      tester.platformDispatcher.textScaleFactorTestValue = 2;
      addTearDown(tester.view.reset);
      addTearDown(tester.platformDispatcher.clearAllTestValues);
      await open(tester, at: Routes.order(orderId), locale: const Locale('ar'));
      serveAgain(
        skipped: [
          for (var i = 0; i < 12; i++)
            {
              'productName': 'Pizza $i',
              'productNameAr': 'بيتزا بالخضار والجبن $i',
              'variantName': 'Large',
              'quantity': 2,
              'reason': 'INVALID_SELECTION',
            },
        ],
      );
      await press(tester);
      expect(tester.takeException(), isNull);
      await tapKey(tester, 'again-open-cart');
      expect(tester.takeException(), isNull);
      expect(find.text(ar.cartTitle), findsOneWidget);
    });

    testWidgets('asks before emptying a cart in use', (tester) async {
      await open(tester, at: Routes.orders);
      serveAgain();
      cartHolds();
      await press(tester);
      expect(find.text(en.againReplaceBody), findsOneWidget);
      await tapText(tester, en.cancel);
      expect(sent(backend, again), hasLength(1));
      expect(find.text(en.cartTitle), findsNothing);

      await press(tester);
      await tapKey(tester, 'again-replace');
      expect(body(sent(backend, again).last), {'replaceCart': true});
      expect(find.text(en.cartTitle), findsOneWidget);
    });

    testWidgets('says when nothing is left, and stays', (tester) async {
      await open(tester, at: Routes.orders);
      backend.overrides[again] = (_) =>
          reply(422, failure('ORDER_AGAIN_UNAVAILABLE'));
      await press(tester);
      expect(find.text(en.forCode('ORDER_AGAIN_UNAVAILABLE')!), findsOneWidget);
      expect(find.text(en.cartTitle), findsNothing);
      expect(tester.widget<OutlinedButton>(button).onPressed, isNotNull);
    });
  });
}
