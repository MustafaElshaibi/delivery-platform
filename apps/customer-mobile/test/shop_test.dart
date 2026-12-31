import 'package:dio/dio.dart';
import 'package:dp_customer/core/location/location_source.dart';
import 'package:dp_customer/features/stores/store_screen.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/harness.dart';
import 'support/shop_api.dart';

/// T-MOBILE-003: browse, cart and cash checkout on the real Dio, session, router and screens,
/// against a scripted API with the server rules the app relies on.
void main() {
  Future<(FakeBackend, ShopApi)> shop(
    WidgetTester tester, {
    bool verified = true,
    bool withAddress = true,
    void Function(ShopApi api)? before,
    FixedLocation? location,
    Locale? locale = const Locale('ar'),
  }) async {
    final backend = FakeBackend(refreshDelay: Duration.zero);
    final api = ShopApi(backend, verified: verified, withAddress: withAddress);
    before?.call(api);
    await launch(
      tester,
      backend: backend,
      store: signedInStore(),
      location: location,
      locale: locale,
    );
    return (backend, api);
  }

  void fillCart(ShopApi api) {
    api.cartStoreId = ShopApi.storeId;
    api.cartItems.add({
      'id': 'item-1',
      'productId': ShopApi.productId,
      'variantId': null,
      'optionIds': [ShopApi.optionSpicy],
      'quantity': 1,
    });
  }

  Future<void> toCheckout(WidgetTester tester) async {
    await tapText(tester, ar.viewCart(1));
    await tapKey(tester, 'checkout');
  }

  testWidgets(
    'a product with a picture shows it in the list; one without shows none (T-CATALOG-003)',
    (tester) async {
      await shop(
        tester,
        before: (api) {
          final withPicture = ShopApi.product()
            ..['imageUrl'] = 'https://cdn.example/product-images/p.jpg';
          final plain = ShopApi.product()
            ..['id'] = 'plain'
            ..['name'] = 'Tea'
            ..['nameAr'] = 'شاي';
          api.backend.overrides['/api/v1/stores/${ShopApi.storeId}/products'] =
              (_) => reply(200, ok([withPicture, plain]));
        },
      );
      await tapText(tester, 'بيت الزربيان');
      expect(find.byType(ProductThumbnail), findsOneWidget);
      expect(
        tester.widget<ProductThumbnail>(find.byType(ProductThumbnail)).url,
        'https://cdn.example/product-images/p.jpg',
      );
      expect(find.text('شاي'), findsOneWidget);
    },
  );

  testWidgets(
    'browses in Arabic, adds with an option, reviews the quote and orders once',
    (tester) async {
      final (backend, api) = await shop(tester);

      // Stores for the default address, with the Arabic name and the server's open state.
      expect(find.text('${ar.deliverTo}: Home'), findsOneWidget);
      expect(find.text('بيت الزربيان'), findsOneWidget);
      expect(find.text(ar.storeOpen), findsOneWidget);
      final stores = sent(backend, '/api/v1/stores').single;
      expect(stores.queryParameters, containsPair('lat', 12.7797));

      await tapText(tester, 'بيت الزربيان');
      expect(find.text('زربيان'), findsOneWidget);
      expect(find.textContaining('2,000.00 YER'), findsOneWidget);

      await tapText(tester, 'زربيان');
      final add = find.byKey(const Key('add-to-cart'));
      expect(
        tester.widget<MorphButton>(add).onPressed,
        isNull,
        reason: 'a required option is not chosen',
      );
      await tapText(tester, 'حار');
      await tapKey(tester, 'add-to-cart');

      expect(body(sent(backend, '/api/v1/cart/items').single), {
        'storeId': ShopApi.storeId,
        'productId': ShopApi.productId,
        'optionIds': [ShopApi.optionSpicy],
        'quantity': 1,
        'replaceCart': false,
      });

      await toCheckout(tester);
      expect(find.text(ar.checkoutTitle), findsOneWidget);
      // The delivery fee stands below the first screen.
      await tester.scrollUntilVisible(
        find.textContaining('500.00 YER'),
        100,
        scrollable: find.byType(Scrollable).first,
      );
      expect(
        find.textContaining('2,600.00 YER'),
        findsOneWidget,
      ); // total from the server

      await tapText(tester, ar.placeOrder);

      expect(find.text(ar.orderPlacedTitle), findsOneWidget);
      expect(find.text(ar.orderStatus('WAITING_FOR_STORE')), findsOneWidget);
      final place = sent(backend, '/api/v1/orders', method: 'POST').single;
      expect(place.headers['Idempotency-Key'], isA<String>());
      expect(body(place), {
        'quoteId': 'q-1',
        'addressId': 'addr-1',
        'paymentMethod': 'CASH',
      });
      expect(api.orderSeq, 1);
    },
  );

  for (final (locale, strings) in [('ar', ar), ('en', en)]) {
    testWidgets(
      'a product that needs a prescription says so and has no add button '
      '($locale, D-069)',
      (tester) async {
        final (backend, _) = await shop(
          tester,
          locale: Locale(locale),
          before: (api) {
            api
                    .backend
                    .overrides['/api/v1/stores/${ShopApi.storeId}/products'] =
                (_) => reply(
                  200,
                  ok([ShopApi.product()..['requiresPrescription'] = true]),
                );
          },
        );
        await tapText(
          tester,
          locale == 'ar' ? 'بيت الزربيان' : 'Zurbian House',
        );
        expect(find.text(strings.prescriptionNotSold), findsOneWidget);
        await tapText(tester, locale == 'ar' ? 'زربيان' : 'Zurbian');
        expect(find.byKey(const Key('prescription-notice')), findsOneWidget);
        expect(find.byKey(const Key('add-to-cart')), findsNothing);
        expect(find.byKey(const Key('qty-plus')), findsNothing);
        expect(sent(backend, '/api/v1/cart/items'), isEmpty);
      },
    );
  }

  testWidgets(
    'a cart line that needs a prescription is named and can be removed (D-069)',
    (tester) async {
      var removed = false;
      final (backend, _) = await shop(
        tester,
        locale: const Locale('en'),
        before: (api) {
          fillCart(api);
          Map<String, Object?> marked() => {
            'storeId': ShopApi.storeId,
            'items': [
              if (!removed)
                {
                  ...(api.cart()['items']! as List<Object?>).single!
                      as Map<String, Object?>,
                  'productName': 'Amoxicillin',
                  'options': <Object?>[],
                  'unitPriceMinor': null,
                  'available': false,
                  'unavailableReason': 'PRESCRIPTION_REQUIRED',
                },
            ],
          };
          api.backend.overrides['/api/v1/cart'] = (_) =>
              reply(200, ok(marked()));
          api.backend.overrides['/api/v1/cart/items/item-1'] = (_) {
            removed = true;
            return reply(200, ok(marked()));
          };
        },
      );
      await tapText(tester, en.viewCart(1));
      expect(find.text('Amoxicillin'), findsOneWidget);
      expect(find.text(en.prescriptionNotSold), findsOneWidget);
      expect(
        tester
            .widget<FilledButton>(find.byKey(const Key('checkout')))
            .onPressed,
        isNull,
      );
      await tapText(tester, en.remove);
      expect(sent(backend, '/api/v1/cart/items/item-1'), hasLength(1));
      expect(find.text(en.cartEmpty), findsOneWidget);
    },
  );

  testWidgets(
    'checkout says in plain words which line the server refused (D-069)',
    (tester) async {
      await shop(
        tester,
        locale: const Locale('en'),
        before: (api) {
          fillCart(api);
          api.placeRefusals.add(
            () => reply(422, {
              'success': false,
              'error': {
                'code': 'PRESCRIPTION_REQUIRED',
                'message': 'server text the app never shows',
                'details': [
                  {'field': ShopApi.productId, 'issue': 'Zurbian'},
                ],
              },
              'meta': {'requestId': 'req-rx'},
            }),
          );
        },
      );
      await tapText(tester, en.viewCart(1));
      await tapKey(tester, 'checkout');
      await tapText(tester, en.placeOrder);
      expect(find.text('Zurbian: ${en.prescriptionNotSold}'), findsOneWidget);
    },
  );

  for (final (locale, shown) in [('ar', 'ورود'), ('en', 'Flowers')]) {
    testWidgets('a store shows the name of its type in $locale (D-068)', (
      tester,
    ) async {
      await shop(
        tester,
        locale: Locale(locale),
        before: (api) {
          final flowers = ShopApi.store(
            ShopApi.storeId,
            type: {
              'code': 'FLOWERS',
              'name': 'Flowers',
              'nameAr': 'ورود',
              'icon': 'flowers',
              'asksMissingItems': false,
            },
          );
          api.backend.overrides['/api/v1/stores'] = (_) =>
              reply(200, ok([flowers]));
          // Cards name the kind where the home lists several (T-MOBILE-010).
          api.backend.overrides['/api/v1/store-types'] = (_) => reply(
            200,
            ok([
              ShopApi.kind('RESTAURANT', 'Restaurant', 'مطعم'),
              ShopApi.kind('GROCERY', 'Grocery', 'بقالة'),
            ]),
          );
        },
      );
      expect(find.textContaining(shown), findsOneWidget);
    });
  }

  testWidgets(
    'a lost response is retried with the same key and never orders twice',
    (tester) async {
      final (backend, api) = await shop(tester, before: fillCart);
      final placeHandler = backend.overrides['/api/v1/orders']!;
      var lose = true;
      backend.overrides['/api/v1/orders'] = (r) async {
        final response = await placeHandler(
          r,
        ); // the server places the order...
        if (r.method == 'POST' && lose) {
          lose = false; // ...and the response never arrives.
          throw DioException(
            requestOptions: r,
            type: DioExceptionType.connectionError,
          );
        }
        return response;
      };

      await toCheckout(tester);
      await tapText(tester, ar.placeOrder);
      expect(find.text(ar.errOffline), findsOneWidget);

      await tapText(tester, ar.placeOrder);

      expect(find.text(ar.orderPlacedTitle), findsOneWidget);
      expect(api.placeKeys, hasLength(2));
      expect(
        api.placeKeys.toSet(),
        hasLength(1),
        reason: 'the retry reuses the key',
      );
      expect(api.orderSeq, 1, reason: 'one order, replayed');
    },
  );

  testWidgets(
    'QUOTE_CHANGED shows the new total and confirms again with a new key',
    (tester) async {
      final (backend, api) = await shop(tester, before: fillCart);
      api.storeQuote('q-fresh', payableMinor: '275000');
      api.placeRefusals.add(
        () => reply(
          409,
          failure(
            'QUOTE_CHANGED',
            details: [
              {'field': 'quoteId', 'issue': 'q-fresh'},
              {'field': 'reason', 'issue': 'DELIVERY_FEE'},
            ],
          ),
        ),
      );

      await toCheckout(tester);
      await tapText(tester, ar.placeOrder);

      expect(find.text(ar.quoteChanged), findsOneWidget);
      expect(find.textContaining('2,750.00 YER'), findsOneWidget);
      expect(
        find.text(ar.orderPlacedTitle),
        findsNothing,
        reason: 'the customer confirms the new total',
      );

      await tapText(tester, ar.placeOrder);

      expect(find.text(ar.orderPlacedTitle), findsOneWidget);
      final places = sent(backend, '/api/v1/orders', method: 'POST').toList();
      expect(body(places.last)['quoteId'], 'q-fresh');
      expect(
        api.placeKeys[0],
        isNot(api.placeKeys[1]),
        reason: 'a new quote gets a new key',
      );
    },
  );

  testWidgets(
    'an unverified customer confirms the phone at checkout and comes back',
    (tester) async {
      const challengeId = '3c1f0d6e-7a2b-4c5d-8e9f-0000000000c1';
      final (backend, api) = await shop(
        tester,
        verified: false,
        before: fillCart,
      );
      backend.overrides
        ..['/api/v1/me/phone/verification'] = ((_) =>
            reply(202, ok({'challengeId': challengeId})))
        ..['/api/v1/me/verifications/$challengeId/confirm'] = ((_) {
          api.verified = true;
          return reply(200, ok({'status': 'ok'}));
        });

      expect(
        find.text(ar.verifyBanner),
        findsOneWidget,
        reason: 'browsing is open before verification',
      );
      await toCheckout(tester);
      await tapText(tester, ar.placeOrder);

      expect(find.text(ar.verifyTitle), findsOneWidget);
      expect(sent(backend, '/api/v1/orders', method: 'POST'), isEmpty);

      await tapText(tester, ar.sendCode);
      await tester.enterText(find.byKey(const Key('code')), '123456');
      await tapText(tester, ar.confirm);

      expect(
        find.text(ar.checkoutTitle),
        findsOneWidget,
        reason: 'back to checkout, not home',
      );
      await tapText(tester, ar.placeOrder);
      expect(find.text(ar.orderPlacedTitle), findsOneWidget);
    },
  );

  testWidgets(
    'a server refusal for an unverified phone also leads to verification',
    (tester) async {
      final (_, api) = await shop(tester, before: fillCart);
      // The phone was changed elsewhere after the profile loaded.
      api.placeRefusals.add(() {
        api.verified = false;
        return reply(403, failure('PHONE_NOT_VERIFIED'));
      });

      await toCheckout(tester);
      await tapText(tester, ar.placeOrder);

      expect(find.text(ar.verifyTitle), findsOneWidget);
    },
  );

  testWidgets('QUOTE_ALREADY_USED goes to my orders instead of an error', (
    tester,
  ) async {
    final (_, api) = await shop(tester, before: fillCart);
    api.placedByKey['earlier-attempt'] = ShopApi.order('order-earlier');
    api.placeRefusals.add(() => reply(409, failure('QUOTE_ALREADY_USED')));

    await toCheckout(tester);
    await tapText(tester, ar.placeOrder);

    expect(find.text(ar.myOrders), findsOneWidget);
    expect(find.text('بيت الزربيان'), findsOneWidget);
    expect(find.text(ar.orderStatus('WAITING_FOR_STORE')), findsOneWidget);
  });

  testWidgets(
    'a business refusal shows its own message and keeps the review open',
    (tester) async {
      final (_, api) = await shop(tester, before: fillCart);
      api.placeRefusals.add(() => reply(422, failure('CASH_ORDER_LIMIT')));

      await toCheckout(tester);
      await tapText(tester, ar.placeOrder);

      expect(find.text(ar.forCode('CASH_ORDER_LIMIT')!), findsOneWidget);
      expect(find.text(ar.checkoutTitle), findsOneWidget);
    },
  );

  for (final code in ['CASH_ORDER_VALUE_LIMIT', 'CASH_ORDER_FREQUENCY_LIMIT']) {
    testWidgets('$code shows its own message and never offers to pay online', (
      tester,
    ) async {
      final (_, api) = await shop(tester, before: fillCart);
      api.placeRefusals.add(
        () => reply(
          422,
          failure(
            code,
            // The app has no online checkout yet, so it ignores this.
            details: [
              {'field': 'alternative', 'issue': 'ONLINE'},
            ],
          ),
        ),
      );

      await toCheckout(tester);
      await tapText(tester, ar.placeOrder);

      expect(find.text(ar.forCode(code)!), findsOneWidget);
    });
  }

  testWidgets('adding from another store asks before replacing the cart', (
    tester,
  ) async {
    final (backend, api) = await shop(
      tester,
      before: (api) {
        fillCart(api);
        api.cartStoreId = ShopApi.otherStoreId;
      },
    );

    await tapText(tester, 'بيت الزربيان');
    await tapText(tester, 'زربيان');
    await tapText(tester, 'حار');
    await tapKey(tester, 'add-to-cart');

    expect(find.text(ar.replaceCartTitle), findsOneWidget);
    await tapText(tester, ar.replaceCartConfirm);

    final adds = sent(backend, '/api/v1/cart/items').toList();
    expect(adds.map((r) => body(r)['replaceCart']), [false, true]);
    expect(api.cartStoreId, ShopApi.storeId);
    expect(api.cartItems, hasLength(1));
  });

  testWidgets(
    'a new customer adds an address from the device location, then sees stores',
    (tester) async {
      final location = FixedLocation(const GeoPoint(12.7797, 45.0367));
      final (backend, _) = await shop(
        tester,
        withAddress: false,
        location: location,
      );

      expect(find.text(ar.noAddressTitle), findsOneWidget);
      await tapText(tester, ar.addAddress);
      await tapKey(tester, 'locate');
      expect(find.text(ar.locationCaptured), findsOneWidget);
      await tester.enterText(find.byKey(const Key('label')), 'Home');
      for (final field in ['region', 'city', 'district']) {
        await tester.enterText(find.byKey(Key(field)), 'Crater');
      }
      await tester.enterText(
        find.byKey(const Key('details')),
        'Crater, next to the mosque',
      );
      await tester.ensureVisible(find.text(ar.saveAddress));
      await tapText(tester, ar.saveAddress);

      final created = body(
        sent(backend, '/api/v1/me/addresses', method: 'POST').single,
      );
      expect(created['location'], {'lat': 12.7797, 'lng': 45.0367});
      expect(created['district'], 'Crater');
      expect(created['landmark'], isNull);
      expect(
        created['courierNotes'],
        isNull,
        reason: 'empty notes are not sent as text',
      );
      expect(find.text('بيت الزربيان'), findsOneWidget);
    },
  );

  testWidgets('an English-only market shows the app in English', (
    tester,
  ) async {
    await shop(
      tester,
      locale: null,
      before: (api) => api.coverage = {
        'covered': true,
        'ambiguous': false,
        'markets': [
          {
            ...(ShopApi.oneMarket['markets']! as List<Map<String, Object>>)
                .single,
            'languages': ['en'],
            'defaultLanguage': 'en',
          },
        ],
      },
    );
    final context = tester.element(find.byType(Scaffold).first);
    expect(Localizations.localeOf(context).languageCode, 'en');
  });

  testWidgets(
    'no location permission says so and nothing is saved without a location',
    (tester) async {
      final location = FixedLocation(
        const GeoPoint(0, 0),
        problem: LocationProblem.denied,
      );
      final (backend, _) = await shop(
        tester,
        withAddress: false,
        location: location,
      );

      await tapText(tester, ar.addAddress);
      await tapKey(tester, 'locate');
      expect(find.text(ar.locDenied), findsOneWidget);

      await tester.enterText(find.byKey(const Key('label')), 'Home');
      await tester.enterText(
        find.byKey(const Key('details')),
        'Crater, next to the mosque',
      );
      await tester.ensureVisible(find.text(ar.saveAddress));
      await tapText(tester, ar.saveAddress);

      expect(find.text(ar.locationNeeded), findsOneWidget);
      expect(sent(backend, '/api/v1/me/addresses', method: 'POST'), isEmpty);
    },
  );

  testWidgets(
    'saving an address where markets overlap asks which one, then saves with it',
    (tester) async {
      final (backend, _) = await shop(
        tester,
        withAddress: false,
        location: FixedLocation(const GeoPoint(12.7797, 45.0367)),
      );
      final addresses = backend.overrides['/api/v1/me/addresses']!;
      backend.overrides['/api/v1/me/addresses'] = (r) =>
          r.method == 'POST' && !(r.data as String).contains('m-east')
          ? reply(409, {
              'success': false,
              'error': {
                'code': 'MARKET_AMBIGUOUS',
                'message': 'Choose one.',
                'details': [
                  {'field': 'marketId', 'issue': 'm-west Aden West'},
                  {'field': 'marketId', 'issue': 'm-east Aden East'},
                ],
              },
              'meta': {'requestId': 'req-1'},
            })
          : addresses(r);

      await tapText(tester, ar.addAddress);
      await tapKey(tester, 'locate');
      await tester.enterText(find.byKey(const Key('label')), 'Home');
      for (final field in ['region', 'city', 'district']) {
        await tester.enterText(find.byKey(Key(field)), 'Crater');
      }
      await tester.enterText(
        find.byKey(const Key('details')),
        'Crater, next to the mosque',
      );
      await tester.ensureVisible(find.text(ar.saveAddress));
      await tapText(tester, ar.saveAddress);
      await tapText(tester, 'Aden East');

      expect(
        body(
          sent(backend, '/api/v1/me/addresses', method: 'POST').last,
        )['marketId'],
        'm-east',
      );
      expect(find.text('بيت الزربيان'), findsOneWidget);
    },
  );

  testWidgets('where markets overlap the customer picks one', (tester) async {
    final (backend, _) = await shop(
      tester,
      before: (api) => api.coverage = {
        'covered': true,
        'ambiguous': true,
        'markets': [
          {
            'marketId': 'm-west',
            'marketCode': 'w',
            'marketName': 'Aden West',
            'currencyCode': 'YER',
            'countryCode': 'YE',
            'languages': ['ar', 'en'],
            'defaultLanguage': 'ar',
          },
          {
            'marketId': 'm-east',
            'marketCode': 'e',
            'marketName': 'Aden East',
            'currencyCode': 'YER',
            'countryCode': 'YE',
            'languages': ['ar', 'en'],
            'defaultLanguage': 'ar',
          },
        ],
      },
    );

    expect(find.text(ar.chooseMarket), findsOneWidget);
    await tapText(tester, 'Aden East');

    // The choice is saved on the address, so quote and order use the same market (DC-003).
    expect(
      body(
        sent(backend, '/api/v1/me/addresses/addr-1', method: 'PATCH').single,
      ),
      {'marketId': 'm-east'},
    );
    expect(
      sent(backend, '/api/v1/stores').last.queryParameters['marketId'],
      'm-east',
    );
    expect(find.text('بيت الزربيان'), findsOneWidget);
  });

  for (final empty in [false, true]) {
    testWidgets(
      'an address the cart cannot reach asks first: ${empty ? 'empty the cart' : 'keep the previous address'}',
      (tester) async {
        final (backend, api) = await shop(
          tester,
          before: (api) {
            fillCart(api);
            api.addresses.add(ShopApi.address('addr-2', 'Work'));
          },
        );
        backend.overrides['/api/v1/checkout/quote'] = (_) =>
            reply(422, failure('ADDRESS_MARKET_MISMATCH'));

        await tapText(tester, ar.changeAddress);
        await tapText(tester, 'Work');
        expect(find.text(ar.cartAddressTitle), findsOneWidget);
        await tapText(tester, empty ? ar.emptyCart : ar.keepAddress);

        expect(
          find.text('${ar.deliverTo}: ${empty ? 'Work' : 'Home'}'),
          findsOneWidget,
        );
        expect(api.cartItems, empty ? isEmpty : hasLength(1));
      },
    );
  }

  testWidgets('an address no market covers says we do not deliver there', (
    tester,
  ) async {
    await shop(
      tester,
      before: (api) => api.coverage = {
        'covered': false,
        'ambiguous': false,
        'markets': <Object?>[],
      },
    );

    expect(find.text(ar.notCovered), findsOneWidget);
  });

  testWidgets('offline browsing offers a retry', (tester) async {
    var online = false;
    final (backend, _) = await shop(tester);
    final stores = backend.overrides['/api/v1/stores']!;
    backend.overrides['/api/v1/stores'] = (r) => online
        ? stores(r)
        : throw DioException(
            requestOptions: r,
            type: DioExceptionType.connectionError,
          );
    // Re-browse with the network down (pull the address list again).
    await tapText(tester, ar.changeAddress);
    await tapText(tester, 'Home · ${ar.defaultAddress}');

    expect(find.text(ar.errOffline), findsOneWidget);
    online = true;
    await tester.ensureVisible(find.text(ar.retry));
    await tester.pump();
    await tapText(tester, ar.retry);
    expect(find.text('بيت الزربيان'), findsOneWidget);
  });
}
