import 'package:dp_customer/features/favourites/favourite_strings.dart';
import 'package:dp_customer/features/home/home_screen.dart';
import 'package:dp_customer/features/orders/reorder_strings.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/harness.dart';
import 'support/shop_api.dart';

/// T-MOBILE-011: favourite stores and "order again", on the real Dio, router and screens
/// against a scripted API.
void main() {
  const idsPath = '/api/v1/me/favourite-stores/ids';
  const listPath = '/api/v1/me/favourite-stores';
  const onePath = '/api/v1/me/favourite-stores/${ShopApi.storeId}';
  const reorderPath = '/api/v1/orders/order-9/reorder';

  late Set<String> marked;

  FakeBackend backend({List<Object?>? shown, bool full = false}) {
    final fake = FakeBackend(refreshDelay: Duration.zero);
    ShopApi(fake);
    marked = {};
    fake.overrides[idsPath] = (_) =>
        reply(200, ok({'storeIds': marked.toList()}));
    fake.overrides[onePath] = (r) {
      if (r.method == 'PUT') {
        if (full) return reply(422, failure('FAVOURITES_FULL'));
        marked.add(ShopApi.storeId);
      } else {
        marked.remove(ShopApi.storeId);
      }
      return reply(200, ok({'status': 'ok'}));
    };
    fake.overrides[listPath] = (_) => reply(
      200,
      ok(
        shown ??
            [
              for (final id in marked)
                {...ShopApi.store(id), 'opensNext': null},
            ],
      ),
    );
    return fake;
  }

  Future<FakeBackend> start(
    WidgetTester tester, {
    FakeBackend? fake,
    Locale locale = const Locale('ar'),
  }) => launch(
    tester,
    backend: fake ?? backend(),
    store: signedInStore(),
    locale: locale,
  );

  Future<void> openStore(WidgetTester tester) async {
    await tester.tap(find.byType(StoreCard).first);
    await settle(tester);
  }

  /// A finished order, opened from the order list.
  Future<void> openOrder(
    WidgetTester tester, {
    String status = 'COMPLETED',
  }) async {
    final fake = backendOf!;
    final order = {...ShopApi.order('order-9'), 'status': status};
    fake.overrides['/api/v1/orders'] = (_) => reply(
      200,
      ok([
        {
          'id': 'order-9',
          'orderNumber': '48213907',
          'storeId': ShopApi.storeId,
          'storeName': 'Zurbian House',
          'status': status,
          'customerStatus': 'DELIVERED',
          'currency': 'YER',
          'payableMinor': '260000',
          'confirmedPayableMinor': '260000',
          ...ShopApi.listed,
          'deliveryWindow': null,
          'createdAt': '2026-11-27T10:00:00.000Z',
        },
      ]),
    );
    fake.overrides['/api/v1/orders/order-9'] = (_) => reply(200, ok(order));
    await start(tester, fake: fake, locale: orderLocale);
    await tapText(
      tester,
      orderLocale.languageCode == 'en' ? en.navOrders : ar.navOrders,
    );
    await tapKey(tester, 'order-row-order-9');
  }

  Map<String, Object?> report({
    bool filled = true,
    List<Object?> changes = const [],
    List<Object?> priceChanges = const [],
  }) => {
    'storeId': ShopApi.storeId,
    'currency': 'YER',
    'filled': filled,
    'changes': changes,
    'priceChanges': priceChanges,
    'cart': {'storeId': null, 'items': <Object?>[]},
  };

  Map<String, Object?> change(
    String name,
    String reason, {
    int ordered = 1,
    int added = 0,
  }) => {
    'productName': name,
    'productNameAr': null,
    'variantName': null,
    'reason': reason,
    'orderedQuantity': ordered,
    'addedQuantity': added,
  };

  Future<void> scrollTo(WidgetTester tester, Finder finder) async {
    await tester.scrollUntilVisible(
      finder,
      200,
      scrollable: find.byType(Scrollable).first,
    );
    await settle(tester);
  }

  testWidgets('the heart marks and unmarks a store', (tester) async {
    final fake = await start(tester);
    await openStore(tester);
    expect(find.byTooltip(FavouriteStrings.ar.add), findsOneWidget);

    await tapKey(tester, 'favourite-toggle');
    expect(sent(fake, onePath, method: 'PUT'), hasLength(1));
    expect(find.byTooltip(FavouriteStrings.ar.remove), findsOneWidget);
    expect(find.byIcon(Icons.favorite_rounded), findsOneWidget);

    await tapKey(tester, 'favourite-toggle');
    expect(sent(fake, onePath, method: 'DELETE'), hasLength(1));
    expect(find.byTooltip(FavouriteStrings.ar.add), findsOneWidget);
  });

  testWidgets('a full list is said, and the heart stays empty', (tester) async {
    await start(tester, fake: backend(full: true));
    await openStore(tester);
    await tapKey(tester, 'favourite-toggle');
    expect(find.text(FavouriteStrings.ar.full), findsOneWidget);
    expect(find.byIcon(Icons.favorite_rounded), findsNothing);
  });

  testWidgets('the list is reached from home and from the account', (
    tester,
  ) async {
    final fake = await start(tester);
    await tapKey(tester, 'open-favourites');
    expect(find.text(FavouriteStrings.ar.emptyTitle), findsOneWidget);
    expect(sent(fake, listPath), isEmpty);
    await tester.tap(find.byType(BackButton));
    await settle(tester);
    await tapKey(tester, 'open-account');
    expect(find.byKey(const Key('account-favourites')), findsOneWidget);
  });

  testWidgets('favourites are those the server shows here, right to left', (
    tester,
  ) async {
    final fake = backend();
    marked.add(ShopApi.storeId);
    await start(tester, fake: fake);
    await tapKey(tester, 'open-favourites');

    expect(find.text('بيت الزربيان'), findsOneWidget);
    final query = sent(fake, listPath).single.queryParameters;
    expect(query, containsPair('lat', 12.7797));
    expect(
      Directionality.of(tester.element(find.byType(StoreCard))),
      TextDirection.rtl,
    );
    expect(find.text(FavouriteStrings.ar.someElsewhere), findsNothing);
  });

  testWidgets('says when marked stores are not available at this address', (
    tester,
  ) async {
    final fake = backend(shown: []);
    marked.add(ShopApi.storeId);
    await start(tester, fake: fake, locale: const Locale('en'));
    await tapKey(tester, 'open-favourites');
    expect(find.byType(StoreCard), findsNothing);
    expect(find.text(FavouriteStrings.en.noneHere), findsOneWidget);
  });

  testWidgets('an order still on its way cannot be ordered again', (
    tester,
  ) async {
    backendOf = backend();
    await openOrder(tester, status: 'PLACED');
    expect(find.byKey(const Key('order-again')), findsNothing);
  });

  testWidgets('with nothing to report, order again opens the cart', (
    tester,
  ) async {
    final fake = backendOf = backend();
    fake.overrides[reorderPath] = (_) => reply(200, ok(report()));
    await openOrder(tester);
    await scrollTo(tester, find.byKey(const Key('order-again')));
    await tapKey(tester, 'order-again');
    expect(body(sent(fake, reorderPath).single), {'replaceCart': false});
    expect(find.text(ReorderStrings.ar.added), findsOneWidget);
    expect(find.widgetWithText(AppBar, ar.cartTitle), findsOneWidget);
  });

  testWidgets('a cart with items is replaced only after the customer agrees', (
    tester,
  ) async {
    final fake = backendOf = backend();
    fake.overrides[reorderPath] = (r) => body(r)['replaceCart'] == true
        ? reply(200, ok(report()))
        : reply(409, failure('CART_NOT_EMPTY'));
    await openOrder(tester);
    await scrollTo(tester, find.byKey(const Key('order-again')));

    await tapKey(tester, 'order-again');
    expect(find.text(ReorderStrings.ar.replaceBody), findsOneWidget);
    await tapText(tester, ar.cancel);
    expect(sent(fake, reorderPath), hasLength(1));

    await tapKey(tester, 'order-again');
    await tapKey(tester, 'reorder-replace');
    expect(body(sent(fake, reorderPath).last), {'replaceCart': true});
    expect(find.widgetWithText(AppBar, ar.cartTitle), findsOneWidget);
  });

  testWidgets('lists what was left out, reduced or priced differently', (
    tester,
  ) async {
    orderLocale = const Locale('en');
    addTearDown(() => orderLocale = const Locale('ar'));
    final fake = backendOf = backend();
    fake.overrides[reorderPath] = (_) => reply(
      200,
      ok(
        report(
          changes: [
            change('Soup', 'REMOVED'),
            change('Salad', 'UNAVAILABLE'),
            change('Burger', 'OPTION_GONE'),
            change('Wrap', 'OPTIONS_CHANGED'),
            change('Syrup', 'PRESCRIPTION'),
            change('Milk', 'STOCK', ordered: 3, added: 1),
            change('Bread', 'STOCK', ordered: 2),
            // A reason added after this version of the app.
            change('Cake', 'SOMETHING_NEW'),
          ],
          priceChanges: [
            {
              'productName': 'Zurbian',
              'productNameAr': 'زربيان',
              'variantName': null,
              'oldUnitPriceMinor': '200000',
              'newUnitPriceMinor': '250000',
            },
          ],
        ),
      ),
    );
    await openOrder(tester);
    await scrollTo(tester, find.byKey(const Key('order-again')));
    await tapKey(tester, 'order-again');

    final r = ReorderStrings.en;
    for (final text in [
      r.removed,
      r.unavailable,
      r.optionGone,
      r.optionsChanged,
      r.prescription,
      r.reduced(1, 3),
      r.outOfStock,
    ]) {
      expect(find.text(text), findsAtLeastNWidgets(1), reason: text);
    }
    expect(find.text(r.priceTitle), findsOneWidget);
    expect(find.textContaining('2,000'), findsAtLeastNWidgets(1));
    expect(find.textContaining('2,500'), findsOneWidget);
    await tester.ensureVisible(find.byKey(const Key('reorder-view-cart')));
    await tapKey(tester, 'reorder-view-cart');
    expect(find.widgetWithText(AppBar, en.cartTitle), findsOneWidget);
  });

  for (final (name, locale) in [
    ('Arabic', const Locale('ar')),
    ('English', const Locale('en')),
  ]) {
    testWidgets('a price change is told without the currency: $name', (
      tester,
    ) async {
      orderLocale = locale;
      addTearDown(() => orderLocale = const Locale('ar'));
      final fake = backendOf = backend();
      const storePath = '/api/v1/stores/${ShopApi.storeId}';
      fake.overrides[storePath] = (_) => reply(500, failure('INTERNAL_ERROR'));
      fake.overrides[reorderPath] = (_) => reply(
        200,
        ok(
          report(
            priceChanges: [
              {
                'productName': 'Zurbian',
                'productNameAr': 'زربيان',
                'variantName': null,
                'oldUnitPriceMinor': '200000',
                'newUnitPriceMinor': '250000',
              },
            ],
          ),
        ),
      );
      await openOrder(tester);
      await scrollTo(tester, find.byKey(const Key('order-again')));
      await tapKey(tester, 'order-again');

      expect(sent(fake, storePath), hasLength(1));
      final r = locale.languageCode == 'en'
          ? ReorderStrings.en
          : ReorderStrings.ar;
      final sheet = find.byKey(const Key('reorder-report'));
      Finder inSheet(Finder f) => find.descendant(of: sheet, matching: f);
      expect(inSheet(find.text(r.priceTitle)), findsOneWidget);
      expect(
        inSheet(find.text(locale.languageCode == 'en' ? 'Zurbian' : 'زربيان')),
        findsOneWidget,
      );
      expect(inSheet(find.text(r.priceInCart)), findsOneWidget);
      // No amount is shown or guessed.
      expect(inSheet(find.textContaining(RegExp('[0-9]'))), findsNothing);
      expect(find.byKey(const Key('reorder-view-cart')), findsOneWidget);
    });
  }

  testWidgets('when nothing can be bought, says so and stays', (tester) async {
    final fake = backendOf = backend();
    fake.overrides[reorderPath] = (_) => reply(
      200,
      ok(report(filled: false, changes: [change('Soup', 'REMOVED')])),
    );
    await openOrder(tester);
    await scrollTo(tester, find.byKey(const Key('order-again')));
    await tapKey(tester, 'order-again');
    expect(find.text(ReorderStrings.ar.nothing), findsOneWidget);
    expect(find.byKey(const Key('reorder-view-cart')), findsNothing);
    await tapText(tester, ReorderStrings.ar.close);
    expect(find.byKey(const Key('order-again')), findsOneWidget);
  });

  testWidgets('a store that is gone is said in the customer\'s language', (
    tester,
  ) async {
    final fake = backendOf = backend();
    fake.overrides[reorderPath] = (_) => reply(404, failure('STORE_NOT_FOUND'));
    await openOrder(tester);
    await scrollTo(tester, find.byKey(const Key('order-again')));
    await tapKey(tester, 'order-again');
    expect(find.text(ReorderStrings.ar.storeGone), findsOneWidget);
  });

  for (final (name, locale, brightness) in [
    ('Arabic, dark', const Locale('ar'), Brightness.dark),
    ('Arabic, light', const Locale('ar'), Brightness.light),
    ('English, dark', const Locale('en'), Brightness.dark),
  ]) {
    testWidgets('fits a small phone with large text: $name', (tester) async {
      tester.view
        ..physicalSize = const Size(320, 568)
        ..devicePixelRatio = 1;
      tester.platformDispatcher
        ..platformBrightnessTestValue = brightness
        ..textScaleFactorTestValue = 1.6;
      addTearDown(() {
        tester.view.reset();
        tester.platformDispatcher.clearAllTestValues();
      });
      orderLocale = locale;
      addTearDown(() => orderLocale = const Locale('ar'));
      final fake = backendOf = backend();
      marked.add(ShopApi.storeId);
      fake.overrides[reorderPath] = (_) => reply(
        200,
        ok(
          report(
            changes: [
              change(
                'A dish with a rather long name indeed',
                'STOCK',
                ordered: 3,
                added: 1,
              ),
              change('Another one', 'OPTIONS_CHANGED'),
              change('A third', 'PRESCRIPTION'),
            ],
          ),
        ),
      );
      await openOrder(tester);
      await scrollTo(tester, find.byKey(const Key('order-again')));
      await tapKey(tester, 'order-again');
      expect(find.byKey(const Key('reorder-report')), findsOneWidget);
      expect(
        Theme.of(tester.element(find.byKey(const Key('reorder-report'))))
            .brightness,
        brightness,
      );
      // An overflow would already have failed the test.
      expect(tester.takeException(), isNull);
    });
  }
}

/// The API of the test that is running, and the language its order screens are opened in.
FakeBackend? backendOf;
Locale orderLocale = const Locale('ar');
