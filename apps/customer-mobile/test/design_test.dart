import 'dart:io';

import 'package:dp_customer/app.dart';
import 'package:dp_customer/core/routing/gate.dart';
import 'package:dp_customer/core/routing/router.dart';
import 'package:dp_customer/features/home/home_screen.dart';
import 'package:dp_customer/features/orders/order_progress.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:dp_customer/core/providers.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import 'support/harness.dart';
import 'support/shop_api.dart';

/// T-DESIGN-002: the bottom bar, the logo, the order line and layouts that hold on small phones
/// with large text, in both languages and themes.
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

  GoRouter routerOf(WidgetTester tester) =>
      ProviderScope.containerOf(tester.element(find.byType(CustomerApp)))
          .read(routerProvider);

  Future<ShopApi> shop(
    WidgetTester tester, {
    void Function(ShopApi api)? before,
    Locale locale = const Locale('ar'),
    Branding? branding,
  }) async {
    final backend = FakeBackend(refreshDelay: Duration.zero);
    final api = ShopApi(backend);
    before?.call(api);
    await launch(
      tester,
      backend: backend,
      store: signedInStore(),
      locale: locale,
      overrides: [
        if (branding != null)
          initialBrandingProvider.overrideWithValue(branding),
      ],
    );
    return api;
  }

  void twoKinds(ShopApi api) {
    api.backend.overrides['/api/v1/store-types'] = (_) => reply(
      200,
      ok([
        ShopApi.kind('RESTAURANT', 'Restaurant', 'مطعم'),
        ShopApi.kind('GROCERY', 'Grocery', 'بقالة'),
      ]),
    );
    api.backend.overrides['/api/v1/stores'] = (_) => reply(
      200,
      ok([
        ShopApi.store(ShopApi.storeId),
        {...ShopApi.store(ShopApi.otherStoreId), 'nameAr': 'بقالة الحي'},
      ]),
    );
  }

  /// The first store with a cover and a logo, in the list and on its own page.
  void withPictures(ShopApi api) {
    twoKinds(api);
    final pictured = {
      ...ShopApi.store(ShopApi.storeId),
      'coverUrl': 'https://cdn.example/store-images/cover.jpg',
      'logoUrl': 'https://cdn.example/store-images/logo.png',
    };
    api.backend.overrides['/api/v1/stores'] = (_) => reply(200, ok([pictured]));
    api.backend.overrides['/api/v1/stores/${ShopApi.storeId}'] = (_) =>
        reply(200, ok(pictured));
  }

  testWidgets('the bottom bar switches places and back returns to home first', (
    tester,
  ) async {
    await shop(tester);
    expect(find.byType(HomeScreen), findsOneWidget);

    await tapKey(tester, 'open-orders');
    expect(find.text(ar.noOrders), findsOneWidget);
    await tapKey(tester, 'open-account');
    expect(find.text('Ahmed'), findsOneWidget);

    await tester.binding.handlePopRoute();
    await settle(tester);
    expect(find.byType(HomeScreen), findsOneWidget);
    expect(find.text('بيت الزربيان'), findsOneWidget);
  });

  testWidgets('the logo is drawn for Wassel; another name is written out', (
    tester,
  ) async {
    await shop(tester);
    expect(find.byType(WasselLogo), findsOneWidget);
    expect(find.bySemanticsLabel('وصّل'), findsOneWidget);
  });

  testWidgets('a renamed platform shows its name and its own colour', (
    tester,
  ) async {
    const renamed = Branding(
      version: '2',
      name: LocalizedName('سريع', 'Saree'),
      customerApp: LocalizedName('سريع', 'Saree'),
      courierApp: LocalizedName('مندوب سريع', 'Saree Courier'),
      primary: 0xFF1D4ED8,
      secondary: 0xFF0F172A,
      accent: 0xFFF59E0B,
    );
    await shop(tester, branding: renamed);
    expect(find.byType(WasselLogo), findsNothing);
    expect(find.text('سريع'), findsOneWidget);
    final context = tester.element(find.byType(HomeScreen));
    expect(context.palette.header, Theme.of(context).colorScheme.primary);
    expect(
      Theme.of(context).colorScheme.primary,
      isNot(Color(WasselColors.light.primary)),
    );
  });

  test('every status the API sends has words in both languages', () {
    // customerStatusOf in apps/api/src/modules/ordering/domain/order-state.ts.
    for (final status in [
      'WAITING_FOR_STORE',
      'BEING_PREPARED',
      'READY_FINDING_COURIER',
      'READY_COURIER_ASSIGNED',
      'ON_THE_WAY',
      'DELIVERED',
      'CANCELLED',
      'REJECTED_BY_STORE',
      'STORE_DID_NOT_RESPOND',
      'DELIVERY_FAILED',
      'DELIVERY_PROBLEM',
      'ACTION_REQUIRED',
      'COMPLETING_PAYMENT',
      'CANCELLED_REFUND_PENDING',
      'CANCELLED_REFUND_SUCCEEDED',
      'CANCELLED_REFUND_FAILED',
    ]) {
      expect(ar.orderStatus(status), isNot(status), reason: status);
      expect(en.orderStatus(status), isNot(status), reason: status);
    }
  });

  test('only the normal way has a step; unknown statuses have none', () {
    expect(orderStep('WAITING_FOR_STORE'), 0);
    expect(orderStep('READY_FINDING_COURIER'), 1);
    expect(orderStep('ON_THE_WAY'), 2);
    expect(orderStep('DELIVERED'), 3);
    for (final other in ['CANCELLED', 'DELIVERY_PROBLEM', 'SOMETHING_NEW']) {
      expect(orderStep(other), isNull, reason: other);
    }
  });

  // An overflow fails the test by itself.
  for (final (name, locale, brightness, scale, stores) in [
    ('Arabic, light', const Locale('ar'), Brightness.light, 1.0, twoKinds),
    ('Arabic, large text', const Locale('ar'), Brightness.light, 1.6, twoKinds),
    (
      'Arabic, large text, pictures',
      const Locale('ar'),
      Brightness.light,
      2.0,
      withPictures,
    ),
    (
      'English, dark, large text',
      const Locale('en'),
      Brightness.dark,
      2.0,
      withPictures,
    ),
  ]) {
    testWidgets('screens fit a 320 px phone: $name', (tester) async {
      tester.view
        ..devicePixelRatio = 1
        ..physicalSize = const Size(320, 568);
      tester.platformDispatcher
        ..platformBrightnessTestValue = brightness
        ..textScaleFactorTestValue = scale;
      addTearDown(tester.view.reset);
      addTearDown(tester.platformDispatcher.clearAllTestValues);
      final api = await shop(
        tester,
        locale: locale,
        before: (api) {
          stores(api);
          api.cartStoreId = ShopApi.storeId;
          api.cartItems.add({
            'id': 'item-1',
            'productId': ShopApi.productId,
            'variantId': null,
            'optionIds': [ShopApi.optionSpicy],
            'quantity': 1,
          });
          api.placedByKey['k'] = ShopApi.order('order-1');
          api.backend.overrides['/api/v1/me/favourite-stores'] = (_) => reply(
            200,
            ok([
              for (final (i, id) in [
                ShopApi.storeId,
                ShopApi.otherStoreId,
                'fav-3',
                'fav-4',
              ].indexed)
                {
                  'store': {
                    ...ShopApi.store(id, open: i != 1),
                    'nameAr': 'مطعم ومخبازة بيت الزربيان العدني الأصيل',
                    'opensNext': null,
                  },
                  'delivers': i != 3,
                },
            ]),
          );
        },
      );
      expect(
        Theme.of(tester.element(find.byType(HomeScreen))).brightness,
        brightness,
      );
      for (final place in [
        Routes.home,
        Routes.search,
        Routes.kind('RESTAURANT'),
        Routes.store(ShopApi.storeId),
        Routes.cart,
        Routes.checkout,
        Routes.orders,
        Routes.favourites,
        Routes.account,
        Routes.addresses,
        Routes.merchantApplication,
      ]) {
        routerOf(tester).go(place);
        await settle(tester);
        expect(tester.takeException(), isNull, reason: place);
      }
      for (final status in [
        'READY_FINDING_COURIER',
        'ON_THE_WAY',
        'REJECTED_BY_STORE',
      ]) {
        api.backend.overrides['/api/v1/orders/$status'] = (_) => reply(
          200,
          ok({...ShopApi.order(status), 'customerStatus': status}),
        );
        routerOf(tester).go(Routes.order(status));
        await settle(tester);
        expect(tester.takeException(), isNull, reason: status);
      }
      routerOf(tester).go(Routes.store(ShopApi.storeId));
      await settle(tester);
      api.backend.overrides['/api/v1/search'] = (_) => reply(200, {
        'success': true,
        'data': [
          {
            'store': ShopApi.store(ShopApi.storeId, open: false),
            'moreProducts': true,
            'products': [
              {
                'id': ShopApi.productId,
                'name': 'Zurbian',
                'nameAr': 'زربيان',
                'description': 'Rice with lamb, tamarind and roasted nuts ' * 4,
                'priceMinor': '200000',
                'imageUrl': null,
                'requiresPrescription': true,
                'available': false,
              },
            ],
          },
        ],
        'meta': {'requestId': 'req-1', 'nextCursor': null},
      });
      routerOf(tester).go(Routes.search);
      await settle(tester);
      await tester.enterText(find.byKey(const Key('search-input')), 'zurbian');
      await settle(tester);
      await tester.scrollUntilVisible(
        find.text((locale.languageCode == 'ar' ? ar : en).moreMatches),
        100,
        scrollable: find.byType(Scrollable).last,
      );
      expect(tester.takeException(), isNull, reason: 'search');
      routerOf(tester).go(Routes.store(ShopApi.storeId));
      await settle(tester);
      await tapKey(tester, 'search-menu');
      expect(tester.takeException(), isNull, reason: 'menu search');
      await tester.binding.handlePopRoute();
      await settle(tester);
      await tester.scrollUntilVisible(
        find.text(locale.languageCode == 'ar' ? 'زربيان' : 'Zurbian'),
        100,
        scrollable: find.byType(Scrollable).first,
      );
      // Scrolled right to the top it would lie under the pinned categories.
      await tester.drag(find.byType(Scrollable).first, const Offset(0, 120));
      await settle(tester);
      await tapText(tester, locale.languageCode == 'ar' ? 'زربيان' : 'Zurbian');
      expect(find.byKey(const Key('add-to-cart')), findsOneWidget);
    });
  }

  // "Confirm your phone" and a courier nomination come above everything else on the home screen.
  for (final (name, change) in <(String, void Function(ShopApi))>[
    ('stores', (_) {}),
    ('kinds of store', twoKinds),
    ('no address', (api) => api.addresses.clear()),
    (
      'no stores, order under way',
      (api) {
        api.backend.overrides['/api/v1/store-types'] = (_) =>
            reply(200, ok(<Object?>[]));
        api.placedByKey['k'] = ShopApi.order('order-1');
      },
    ),
    (
      'failed to load',
      (api) =>
          api.backend.overrides['/api/v1/me/addresses'] = (_) =>
              reply(500, failure('INTERNAL_ERROR')),
    ),
  ]) {
    testWidgets('home with both notices fits large text: $name', (
      tester,
    ) async {
      tester.view
        ..devicePixelRatio = 1
        ..physicalSize = const Size(320, 568);
      tester.platformDispatcher.textScaleFactorTestValue = 2;
      addTearDown(tester.view.reset);
      addTearDown(tester.platformDispatcher.clearAllTestValues);
      await shop(
        tester,
        before: (api) {
          api.verified = false;
          api.backend.overrides['/api/v1/courier/nominations'] = (_) => reply(
            200,
            ok([
              {
                'id': 'n1',
                'merchantId': 'aaaaaaaa-0000-4000-8000-000000000001',
                'merchantName': 'Crater Grill',
                'allBranches': true,
                'branches': <Object?>[],
                'vehicleType': 'CAR',
                'expiresAt': '2027-01-01T09:00:00.000Z',
                'createdAt': '2026-12-01T09:00:00.000Z',
              },
            ]),
          );
          change(api);
        },
      );
      expect(tester.takeException(), isNull);
      // Everything below the notices can be reached.
      final last = switch (name) {
        'no address' => find.text(ar.addAddress),
        'failed to load' => find.text(ar.retry),
        'no stores, order under way' => find.text(ar.noStores),
        _ => find.text('بيت الزربيان'),
      };
      await tester.scrollUntilVisible(
        last,
        100,
        scrollable: find
            .descendant(
              of: find.byType(HomeScreen),
              matching: find.byType(Scrollable),
            )
            .first,
      );
      await settle(tester);
      expect(tester.takeException(), isNull);
      expect(last.hitTestable(), findsOneWidget);
    });
  }
}
