import 'package:dio/dio.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/harness.dart';
import 'support/shop_api.dart';

/// T-PROMO-001: the promo code at checkout, the discount on the quote and on an order, and the
/// store's running offers. Every figure comes from the scripted server.
void main() {
  Map<String, Object?> discounted(
    String id, {
    String amount = '20000',
    String payable = '240000',
    String? notice,
  }) => ShopApi.quote(id, payableMinor: payable)
    ..['discountMinor'] = amount
    ..['discount'] = notice == null
        ? {'label': 'Welcome', 'labelAr': 'ترحيب', 'amountMinor': amount}
        : {'label': 'Lunch', 'labelAr': 'غداء', 'amountMinor': amount}
    ..['promoNotice'] = notice;

  /// A quote server that knows the code WELCOME10; [refusal] answers it instead when set.
  String? refusal;
  String? notice;
  var offline = false;
  Future<(FakeBackend, ShopApi)> checkout(
    WidgetTester tester, {
    Locale locale = const Locale('ar'),
  }) async {
    refusal = null;
    notice = null;
    offline = false;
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
    backend.overrides['/api/v1/checkout/quote'] = (r) {
      final id = 'q-${++api.quoteSeq}';
      final code = api.body(r)['promoCode'];
      if (code == null) return reply(201, ok(ShopApi.quote(id)));
      if (offline) {
        throw DioException(
          requestOptions: r,
          type: DioExceptionType.connectionError,
        );
      }
      if (refusal case final refused?) return reply(422, failure(refused));
      return reply(201, ok(discounted(id, notice: notice)));
    };
    await launch(
      tester,
      backend: backend,
      store: signedInStore(),
      locale: locale,
    );
    final strings = locale.languageCode == 'en' ? en : ar;
    await tapText(tester, strings.viewCart(1));
    await tapKey(tester, 'checkout');
    return (backend, api);
  }

  Future<void> reveal(WidgetTester tester, Finder finder) async {
    await tester.ensureVisible(finder);
    await settle(tester);
  }

  Future<void> enterCode(WidgetTester tester, String typed) async {
    // The list builds lazily: with large text the field is not there until scrolled to.
    await tester.scrollUntilVisible(
      find.byKey(const Key('apply-code')),
      200,
      scrollable: find.byType(Scrollable).first,
    );
    await settle(tester);
    await tester.enterText(find.byKey(const Key('promo-code')), typed);
    await tapKey(tester, 'apply-code');
  }

  List<Object?> asked(FakeBackend backend) => [
    for (final r in sent(backend, '/api/v1/checkout/quote'))
      body(r)['promoCode'],
  ];

  for (final (language, strings) in [('ar', ar), ('en', en)]) {
    testWidgets(
      'a code is applied upper-cased, shows its own line and can be removed ($language)',
      (tester) async {
        final (backend, api) = await checkout(tester, locale: Locale(language));
        await enterCode(tester, '  welcome10 ');

        expect(asked(backend), [null, 'WELCOME10']);
        final name = language == 'ar' ? 'ترحيب' : 'Welcome';
        expect(find.text(strings.discountNamed(name)), findsOneWidget);
        expect(find.textContaining('-200.00 YER'), findsOneWidget);
        expect(find.textContaining('2,400.00 YER'), findsOneWidget);
        // Latin letters and digits, also in the right-to-left layout.
        final shown = tester.widget<Text>(find.text('WELCOME10'));
        expect(shown.textDirection, TextDirection.ltr);

        await reveal(tester, find.byKey(const Key('remove-code')));
        await tapKey(tester, 'remove-code');
        expect(asked(backend).last, isNull);
        expect(find.textContaining('2,600.00 YER'), findsOneWidget);
        expect(find.text(strings.discountNamed(name)), findsNothing);
        expect(api.orderSeq, 0);
      },
    );

    testWidgets('each refusal is said next to the field ($language)', (
      tester,
    ) async {
      await checkout(tester, locale: Locale(language));
      for (final code in [
        'PROMO_CODE_UNKNOWN',
        'PROMO_CODE_ENDED',
        'PROMO_CODE_EXHAUSTED',
        'PROMO_CODE_NOT_APPLICABLE',
        'PROMO_CODE_ALREADY_USED',
        'PROMO_CODE_STORE_COURIER',
      ]) {
        refusal = code;
        await enterCode(tester, 'WELCOME10');
        expect(find.text(strings.forCode(code)!), findsOneWidget, reason: code);
      }
      expect(find.textContaining('2,600.00 YER'), findsOneWidget);
    });
  }

  testWidgets('offline says so and keeps the shown price', (tester) async {
    await checkout(tester);
    offline = true;
    await enterCode(tester, 'WELCOME10');
    expect(find.text(ar.errOffline), findsOneWidget);
    expect(find.textContaining('2,600.00 YER'), findsOneWidget);
    expect(find.byKey(const Key('remove-code')), findsNothing);
  });

  testWidgets('a better store offer is explained', (tester) async {
    await checkout(tester);
    notice = 'PROMO_STORE_OFFER_BETTER';
    await enterCode(tester, 'WELCOME10');
    expect(
      find.text(ar.promoNotice('PROMO_STORE_OFFER_BETTER')!),
      findsOneWidget,
    );
  });

  testWidgets(
    'a code that stopped working at order time is said, and the higher total confirmed again',
    (tester) async {
      final (backend, api) = await checkout(tester);
      await enterCode(tester, 'WELCOME10');
      api.placeRefusals.add(
        () => reply(
          409,
          failure(
            'QUOTE_CHANGED',
            details: [
              {'field': 'quoteId', 'issue': 'q-9'},
            ],
          ),
        ),
      );
      refusal = 'PROMO_CODE_EXHAUSTED';

      await reveal(tester, find.text(ar.placeOrder));
      await tapText(tester, ar.placeOrder);

      expect(api.orderSeq, 0, reason: 'nothing was ordered at another total');
      expect(find.text(ar.forCode('PROMO_CODE_EXHAUSTED')!), findsOneWidget);
      expect(asked(backend).last, isNull);
      await reveal(tester, find.text(ar.quoteChanged));
      expect(find.textContaining('2,600.00 YER'), findsOneWidget);
    },
  );

  testWidgets(
    'a store that took its own couriers: the code is dropped, said, and checkout goes on',
    (tester) async {
      final (backend, api) = await checkout(tester);
      await enterCode(tester, 'WELCOME10');
      api.placeRefusals.add(
        () => reply(422, failure('PROMO_CODE_STORE_COURIER')),
      );
      refusal = 'PROMO_CODE_STORE_COURIER';

      await reveal(tester, find.text(ar.placeOrder));
      await tapText(tester, ar.placeOrder);

      expect(api.orderSeq, 0);
      expect(
        find.text(ar.forCode('PROMO_CODE_STORE_COURIER')!),
        findsOneWidget,
      );
      expect(asked(backend).last, isNull);
      expect(find.byKey(const Key('remove-code')), findsNothing);
      await reveal(tester, find.text(ar.placeOrder));
      await tapText(tester, ar.placeOrder);
      expect(api.orderSeq, 1);
    },
  );

  testWidgets('the code and the discount fit large text', (tester) async {
    tester.platformDispatcher.textScaleFactorTestValue = 2;
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    tester.view.physicalSize = const Size(360, 740);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await checkout(tester);
    await enterCode(tester, 'WELCOME10');
    await reveal(tester, find.byKey(const Key('remove-code')));
    expect(tester.takeException(), isNull);
  });

  /// The amount shown beside [label] on the order, in minor units.
  int shownBeside(WidgetTester tester, String label) {
    final row = find.ancestor(
      of: find.text(label),
      matching: find.byType(Wrap),
    );
    final amount = tester
        .widgetList<Text>(
          find.descendant(of: row.first, matching: find.byType(Text)),
        )
        .last
        .data!;
    return int.parse(amount.replaceAll(RegExp(r'[^0-9-]'), ''));
  }

  testWidgets('the lines of a discounted order add up to its total', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(800, 1600);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final backend = FakeBackend(refreshDelay: Duration.zero);
    final api = ShopApi(backend);
    final order = ShopApi.order('order-1')
      ..['discount'] = {
        'label': 'Welcome',
        'labelAr': 'ترحيب',
        'amountMinor': '20000',
      };
    (order['totals']! as Map<String, Object?>)
      ..['discountMinor'] = '20000'
      ..['taxMinor'] = '1250'
      ..['cashRoundingMinor'] = '50'
      ..['payableMinor'] = '241300';
    api.placedByKey['k'] = order;
    backend.overrides['/api/v1/orders/order-1'] = (_) => reply(200, ok(order));
    await launch(
      tester,
      backend: backend,
      store: signedInStore(),
      locale: const Locale('en'),
    );
    await tapKey(tester, 'open-orders');
    await settle(tester);
    await tapText(tester, 'Zurbian House');

    final parts = [
      en.subtotal,
      en.discountNamed('Welcome'),
      en.deliveryFee,
      en.serviceFee,
      en.tax,
      en.cashRounding,
    ];
    final sum = parts.fold(
      0,
      (total, label) => total + shownBeside(tester, label),
    );
    expect(sum, shownBeside(tester, en.total));
    expect(sum, 241300);
  });

  testWidgets('the store page fits its pictures and offers with large text', (
    tester,
  ) async {
    tester.platformDispatcher.textScaleFactorTestValue = 2;
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    tester.view.physicalSize = const Size(360, 740);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final backend = FakeBackend(refreshDelay: Duration.zero);
    ShopApi(backend);
    final store = ShopApi.store(ShopApi.storeId)
      ..['coverUrl'] = 'https://cdn.example/cover.jpg'
      ..['logoUrl'] = 'https://cdn.example/logo.jpg'
      ..['rating'] = {'average': '4.6', 'count': 12}
      ..['openNow'] = {'open': false, 'reason': 'OUTSIDE_HOURS'};
    backend.overrides['/api/v1/stores/${ShopApi.storeId}'] = (_) =>
        reply(200, ok(store));
    backend.overrides['/api/v1/stores/${ShopApi.storeId}/offers'] = (_) =>
        reply(
          200,
          ok([
            {
              'id': 'o-1',
              'name': 'Lunch',
              'nameAr': 'خصم الغداء على كل الأطباق',
            },
            {'id': 'o-2', 'name': 'Family', 'nameAr': 'عرض العائلة في الأسبوع'},
          ]),
        );
    await launch(tester, backend: backend, store: signedInStore());
    await tester.ensureVisible(find.text('بيت الزربيان'));
    await settle(tester);
    await tapText(tester, 'بيت الزربيان');

    await tester.scrollUntilVisible(
      find.byKey(const Key('store-offers')),
      100,
      scrollable: find.byType(Scrollable).first,
    );
    // The category buttons grow with the text instead of cutting it.
    await tester.scrollUntilVisible(
      find.widgetWithText(ChoiceChip, ar.allCategories),
      100,
      scrollable: find.byType(Scrollable).first,
    );
    final chip = find.byType(ChoiceChip).first;
    final label = find.descendant(of: chip, matching: find.byType(Text));
    expect(
      tester.getRect(chip).bottom,
      greaterThanOrEqualTo(tester.getRect(label).bottom),
    );
    expect(tester.takeException(), isNull);
  });

  for (final (language, strings) in [('ar', ar), ('en', en)]) {
    testWidgets('an order shows what was taken off ($language)', (
      tester,
    ) async {
      final backend = FakeBackend(refreshDelay: Duration.zero);
      final api = ShopApi(backend);
      final order = ShopApi.order('order-1')
        ..['discount'] = {
          'label': 'Welcome',
          'labelAr': 'ترحيب',
          'amountMinor': '20000',
        };
      (order['totals']! as Map<String, Object?>)['discountMinor'] = '20000';
      api.placedByKey['k'] = order;
      backend.overrides['/api/v1/orders/order-1'] = (_) =>
          reply(200, ok(order));
      await launch(
        tester,
        backend: backend,
        store: signedInStore(),
        locale: Locale(language),
      );
      await tapKey(tester, 'open-orders');
      await settle(tester);
      await tapText(
        tester,
        language == 'ar' ? 'بيت الزربيان' : 'Zurbian House',
      );

      final name = language == 'ar' ? 'ترحيب' : 'Welcome';
      await reveal(tester, find.text(strings.discountNamed(name)));
      expect(find.textContaining('-200.00 YER'), findsOneWidget);
      expect(find.text(strings.subtotal), findsOneWidget);
    });

    testWidgets('a store names its running offers ($language)', (tester) async {
      final backend = FakeBackend(refreshDelay: Duration.zero);
      ShopApi(backend);
      backend.overrides['/api/v1/stores/${ShopApi.storeId}/offers'] = (_) =>
          reply(
            200,
            ok([
              {'id': 'o-1', 'name': 'Lunch', 'nameAr': 'غداء'},
            ]),
          );
      await launch(
        tester,
        backend: backend,
        store: signedInStore(),
        locale: Locale(language),
      );
      await tapText(
        tester,
        language == 'ar' ? 'بيت الزربيان' : 'Zurbian House',
      );
      expect(
        find.text(strings.storeOffers(language == 'ar' ? 'غداء' : 'Lunch')),
        findsOneWidget,
      );
    });
  }
}
