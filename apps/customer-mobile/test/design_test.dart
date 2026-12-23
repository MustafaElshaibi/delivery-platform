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

  void twoKinds(ShopApi api) =>
      api.backend.overrides['/api/v1/stores'] = (_) => reply(
        200,
        ok([
          ShopApi.store(ShopApi.storeId),
          {
            ...ShopApi.store(ShopApi.otherStoreId, type: ShopApi.groceryType),
            'nameAr': 'بقالة الحي',
          },
        ]),
      );

  /// The first store with a cover and a logo, in the list and on its own page.
  void withPictures(ShopApi api) {
    twoKinds(api);
    final pictured = {
      ...ShopApi.store(ShopApi.storeId),
      'coverUrl': 'https://cdn.example/store-images/cover.jpg',
      'logoUrl': 'https://cdn.example/store-images/logo.png',
    };
    api.backend.overrides['/api/v1/stores'] = (_) => reply(
      200,
      ok([
        pictured,
        {
          ...ShopApi.store(ShopApi.otherStoreId, type: ShopApi.groceryType),
          'nameAr': 'بقالة الحي',
        },
      ]),
    );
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

  testWidgets('stores of one type can be shown alone, then together', (
    tester,
  ) async {
    await shop(tester, before: twoKinds);
    expect(find.byType(StoreCard), findsNWidgets(2));

    await tapKey(tester, 'store-type-GROCERY');
    expect(find.text('بقالة الحي'), findsOneWidget);
    expect(find.text('بيت الزربيان'), findsNothing);

    await tapKey(tester, 'store-type-GROCERY');
    expect(find.byType(StoreCard), findsNWidgets(2));
  });

  testWidgets(
    'a store shows its cover and logo; without them, or if they do not load, its icon',
    (tester) async {
      await shop(tester, before: withPictures);
      final card = find.ancestor(
        of: find.text('بيت الزربيان'),
        matching: find.byType(StoreCard),
      );
      Finder inCard(Type type) =>
          find.descendant(of: card, matching: find.byType(type));
      expect(
        tester.widget<StoreCover>(inCard(StoreCover)).url,
        'https://cdn.example/store-images/cover.jpg',
      );
      // Pictures never load in this test: the icon stands in for the logo.
      expect(inCard(StoreTile), findsOneWidget);
      expect(find.byType(StoreCover), findsOneWidget);

      await tapText(tester, 'بيت الزربيان');
      expect(find.byType(StoreCover), findsOneWidget);
      expect(find.byType(StoreLogo), findsOneWidget);

      // The other store has no pictures: a row with its icon, and no empty photo.
      routerOf(tester).go(Routes.home);
      await settle(tester);
      await tester.scrollUntilVisible(
        find.text('بقالة الحي'),
        100,
        scrollable: find.byType(Scrollable).first,
      );
      final plain = find.ancestor(
        of: find.text('بقالة الحي'),
        matching: find.byType(StoreCard),
      );
      expect(
        find.descendant(of: plain, matching: find.byType(StoreTile)),
        findsOneWidget,
      );
      expect(
        find.descendant(of: plain, matching: find.byType(StoreCover)),
        findsNothing,
      );
    },
  );

  testWidgets(
    'more than two types scroll sideways; an unknown icon still shows',
    (tester) async {
      await shop(
        tester,
        before: (api) => api.backend.overrides['/api/v1/stores'] = (_) => reply(
          200,
          ok([
            ShopApi.store(ShopApi.storeId),
            ShopApi.store(ShopApi.otherStoreId, type: ShopApi.groceryType),
            for (final (i, icon) in [
              'pharmacy',
              'made_later',
              'flowers',
            ].indexed)
              ShopApi.store(
                '01980000-0000-7000-8000-00000000099$i',
                type: {...ShopApi.groceryType, 'code': 'T$i', 'icon': icon},
              ),
          ]),
        ),
      );
      final last = find.byKey(const Key('store-type-T2'));
      await tester.ensureVisible(last);
      await settle(tester);
      await tester.tap(last);
      await settle(tester);
      expect(tester.takeException(), isNull);
      expect(find.byType(StoreCard), findsOneWidget);
    },
  );

  testWidgets('one kind of store only: nothing to choose', (tester) async {
    await shop(tester);
    expect(find.byKey(const Key('store-type-RESTAURANT')), findsNothing);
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
      1.6,
      withPictures,
    ),
    (
      'English, dark, large text',
      const Locale('en'),
      Brightness.dark,
      1.6,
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
        },
      );
      expect(
        Theme.of(tester.element(find.byType(HomeScreen))).brightness,
        brightness,
      );
      for (final place in [
        Routes.home,
        Routes.search,
        Routes.store(ShopApi.storeId),
        Routes.cart,
        Routes.checkout,
        Routes.orders,
        Routes.account,
        Routes.addresses,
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
      api.backend.overrides['/api/v1/products/search'] = (_) => reply(
        200,
        ok([
          {
            'store': ShopApi.store(ShopApi.storeId, open: false),
            'matchCount': 9,
            'products': [ShopApi.product()],
          },
        ]),
      );
      routerOf(tester).go(Routes.search);
      await settle(tester);
      await tester.enterText(find.byKey(const Key('search')), 'zurbian');
      await settle(tester);
      await tester.scrollUntilVisible(
        find.text((locale.languageCode == 'ar' ? ar : en).moreInStore(8)),
        100,
        scrollable: find.byType(Scrollable).last,
      );
      expect(tester.takeException(), isNull, reason: 'dish search');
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
}
