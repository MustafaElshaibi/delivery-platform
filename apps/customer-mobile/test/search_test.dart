import 'dart:async';

import 'package:dio/dio.dart';
import 'package:dp_customer/core/l10n/text_search.dart';
import 'package:dp_customer/features/search/recent_searches.dart';
import 'package:dp_customer/features/search/search_screen.dart';
import 'package:dp_customer/features/shop_providers.dart';
import 'package:dp_customer/features/stores/store_card.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart' show MemoryValueStore;
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/harness.dart';
import 'support/shop_api.dart';

/// T-CATALOG-006: the search tab and the search inside one store's menu, on the real Dio, router and
/// screens against a scripted API.
void main() {
  test('Arabic is found however it is spelled', () {
    for (final (query, name) in [
      ('بقاله', 'بقالة الحي'),
      ('احمد', 'مطعم أحمد'),
      ('مشاوى', 'مشاوي المعلا'),
      ('الزربيان', 'بيت زربيان'),
      ('زربيان بيت', 'بيت الزربيان'),
      ('وصل', 'وصّــل'),
      ('7', 'سوق ٧'),
      ('ZURB', 'Zurbian House'),
      ('  ', 'أي متجر'),
    ]) {
      expect(matchesSearch(query, [name]), isTrue, reason: '$query in $name');
    }
    expect(matchesSearch('زربيان بقالة', ['بيت الزربيان']), isFalse);
    expect(matchesSearch('house', [null, 'Zurbian House']), isTrue);
  });

  Map<String, Object?> found(
    String id,
    String name, {
    bool prescription = false,
    bool more = false,
    String? description,
  }) => {
    'store': {...ShopApi.store(id), 'name': name, 'nameAr': null},
    'products': [
      {
        'id': ShopApi.productId,
        'name': 'Zurbian',
        'nameAr': 'زربيان',
        'description': description,
        'priceMinor': '200000',
        'imageUrl': null,
        'requiresPrescription': prescription,
        'available': true,
      },
    ],
    'moreProducts': more,
  };

  ResponseBody page(List<Object?> results, [String? next]) => reply(200, {
    'success': true,
    'data': results,
    'meta': {'requestId': 'req-1', 'nextCursor': next},
  });

  String other(int n) =>
      '11111111-1111-4111-8111-${n.toString().padLeft(12, '0')}';

  late MemoryValueStore saved;

  Future<FakeBackend> open(
    WidgetTester tester,
    FutureOr<ResponseBody> Function(RequestOptions r) search, {
    Locale locale = const Locale('en'),
    bool openSearch = true,
  }) async {
    saved = MemoryValueStore();
    final backend = FakeBackend(refreshDelay: Duration.zero);
    ShopApi(backend);
    backend.overrides['/api/v1/search'] = search;
    await launch(
      tester,
      backend: backend,
      store: signedInStore(),
      locale: locale,
      overrides: [recentSearchStoreProvider.overrideWithValue(saved)],
    );
    if (openSearch) await tapKey(tester, 'open-search');
    return backend;
  }

  Iterable<RequestOptions> searches(FakeBackend b) => sent(b, '/api/v1/search');

  Future<void> type(WidgetTester tester, String text) async {
    await tester.enterText(find.byKey(const Key('search-input')), text);
    await settle(tester);
  }

  testWidgets('asks once typing rests, not for one letter', (tester) async {
    final backend = await open(tester, (_) => page([]));
    expect(find.text(en.searchPrompt), findsOneWidget);

    await type(tester, 'z');
    expect(searches(backend), isEmpty);

    final input = find.byKey(const Key('search-input'));
    for (final text in ['zu', 'zur', 'zurb']) {
      await tester.enterText(input, text);
      await tester.pump(const Duration(milliseconds: 200));
    }
    expect(searches(backend), isEmpty);
    await settle(tester);

    final query = searches(backend).single.queryParameters;
    expect(query, containsPair('q', 'zurb'));
    expect(query, containsPair('lat', 12.7797));
    expect(find.text(en.noSearchResults), findsOneWidget);
  });

  testWidgets('a product found by its description shows it', (tester) async {
    await open(
      tester,
      (_) => page([found(other(1), 'Grill', description: 'With tamarind')]),
    );
    await type(tester, 'tamarind');
    expect(find.text('Zurbian'), findsOneWidget);
    expect(find.text('With tamarind'), findsOneWidget);
  });

  testWidgets('an older answer never replaces a newer one', (tester) async {
    final slow = Completer<ResponseBody>();
    final backend = await open(
      tester,
      (r) => r.queryParameters['q'] == 'old'
          ? slow.future
          : page([found(other(2), 'Newer store')]),
    );

    await type(tester, 'old');
    await type(tester, 'newer');
    expect(searches(backend).first.cancelToken!.isCancelled, isTrue);
    slow.complete(page([found(other(1), 'Old store')]));
    await settle(tester);

    expect(find.text('Newer store'), findsOneWidget);
    expect(find.text('Old store'), findsNothing);
  });

  testWidgets('shows the matching products, marked where not sold', (
    tester,
  ) async {
    await open(
      tester,
      (_) => page([
        found(ShopApi.storeId, 'Corner', prescription: true, more: true),
      ]),
      locale: const Locale('ar'),
    );
    await type(tester, 'زربيان');

    expect(find.byType(StoreCard), findsOneWidget);
    expect(find.text('زربيان'), findsNWidgets(2)); // the field and the product
    expect(find.textContaining(ar.prescriptionNotSold), findsOneWidget);
    expect(find.text(ar.moreMatches), findsOneWidget);
    expect(
      Directionality.of(tester.element(find.byType(StoreCard))),
      TextDirection.rtl,
    );
  });

  testWidgets('a product opens on its store page', (tester) async {
    await open(tester, (_) => page([found(ShopApi.storeId, 'Corner')]));
    await type(tester, 'zurbian');

    await tapKey(tester, 'result-product-${ShopApi.productId}');
    await settle(tester);

    expect(find.byKey(const Key('add-to-cart')), findsOneWidget);
  });

  testWidgets('reads the next page as the end comes into view', (tester) async {
    final backend = await open(
      tester,
      (r) => r.queryParameters['cursor'] == null
          ? page([found(other(1), 'First')], 'next-1')
          : page([found(other(2), 'Second')]),
    );
    await type(tester, 'zurbian');

    expect(searches(backend), hasLength(2));
    expect(searches(backend).last.queryParameters['cursor'], 'next-1');
    expect(find.text('First'), findsOneWidget);
    expect(find.text('Second'), findsOneWidget);
  });

  testWidgets('offline says so, and retry asks again', (tester) async {
    var online = false;
    await open(tester, (r) {
      if (online) return page([found(other(1), 'Back')]);
      throw DioException.connectionError(requestOptions: r, reason: 'offline');
    });
    await type(tester, 'zurbian');
    expect(find.text(en.errOffline), findsOneWidget);

    online = true;
    await tapText(tester, en.retry);
    expect(find.text('Back'), findsOneWidget);
  });

  testWidgets('keeps recent searches on the device, and clears them', (
    tester,
  ) async {
    final backend = await open(tester, (_) => page([]));
    await type(tester, 'bread');
    expect(saved.value, isNull); // typing alone is not remembered
    await tester.testTextInput.receiveAction(TextInputAction.search);
    await settle(tester);
    expect(saved.value, contains('bread'));

    await tapKey(tester, 'search-clear');
    expect(find.text(en.recentSearches), findsOneWidget);
    final before = searches(backend).length;
    await tapText(tester, 'bread');
    expect(searches(backend).length, before + 1);

    await tapKey(tester, 'search-clear');
    await tapKey(tester, 'clear-recent');
    expect(saved.value, isNull);
    expect(find.text(en.searchPrompt), findsOneWidget);
  });

  testWidgets('a session that ended leaves no searches behind', (tester) async {
    final kept = MemoryValueStore('{"owner":"someone","items":["bread"]}');
    await launch(
      tester,
      backend: FakeBackend(refreshDelay: Duration.zero),
      overrides: [recentSearchStoreProvider.overrideWithValue(kept)],
    );
    expect(kept.value, isNull);
  });

  testWidgets('large text does not overflow', (tester) async {
    tester.platformDispatcher.textScaleFactorTestValue = 2;
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    tester.view.physicalSize = const Size(360, 740);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);

    await open(
      tester,
      (_) => page([
        found(ShopApi.storeId, 'A store with a rather long name', more: true),
      ]),
      locale: const Locale('ar'),
    );
    await type(tester, 'zurbian');

    expect(find.byType(StoreCard), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  /// The store's menu with a second product.
  void withTea(FakeBackend backend) =>
      backend.overrides['/api/v1/stores/${ShopApi.storeId}/products'] = (_) =>
          reply(
            200,
            ok([
              ShopApi.product(),
              {
                ...ShopApi.product(),
                'id': 'tea',
                'name': 'Aden tea',
                'nameAr': 'شاي عدني',
                'description': null,
              },
            ]),
          );

  testWidgets('more matches open the store with its menu searched', (
    tester,
  ) async {
    withTea(
      await open(
        tester,
        (_) => page([found(ShopApi.storeId, 'Corner', more: true)]),
        locale: const Locale('ar'),
      ),
    );
    await type(tester, 'rice');
    await tapText(tester, ar.moreMatches);
    expect(find.widgetWithText(TextField, 'rice'), findsOneWidget);
    expect(find.text('زربيان'), findsOneWidget);
    expect(find.text('شاي عدني'), findsNothing);
  });

  testWidgets('another delivery address searches again', (tester) async {
    final backend = await open(tester, (_) => page([]));
    await type(tester, 'zurbian');
    expect(searches(backend), hasLength(1));

    backend.overrides['/api/v1/me/addresses'] = (_) => reply(
      200,
      ok([
        {
          ...ShopApi.address('addr-1', 'Home', isDefault: true),
          'location': {'lat': 13.5, 'lng': 44.0},
        },
      ]),
    );
    ProviderScope.containerOf(tester.element(find.byType(SearchScreen)))
        .invalidate(addressesProvider);
    await settle(tester);
    expect(searches(backend), hasLength(2));
    expect(searches(backend).last.queryParameters['lat'], 13.5);
  });

  testWidgets('without an address, search asks for one', (tester) async {
    final backend = FakeBackend(refreshDelay: Duration.zero);
    ShopApi(backend, withAddress: false);
    await launch(tester, backend: backend, store: signedInStore());
    await tapKey(tester, 'open-search');
    expect(find.text(ar.noAddressTitle), findsOneWidget);
  });

  testWidgets('a menu is searched; back returns to the whole menu', (
    tester,
  ) async {
    final backend = await open(
      tester,
      (_) => page([]),
      locale: const Locale('ar'),
      openSearch: false,
    );
    withTea(backend);
    await tapText(tester, 'بيت الزربيان');
    await tapKey(tester, 'search-menu');
    await type(tester, 'شاى');
    expect(find.text('شاي عدني'), findsOneWidget);
    expect(find.text('زربيان'), findsNothing);
    await type(tester, 'بيتزا');
    expect(find.text(ar.noProductFound), findsOneWidget);

    await tester.binding.handlePopRoute();
    await settle(tester);
    expect(find.byKey(const Key('search-input')), findsNothing);
    expect(find.byKey(const Key('search-menu')), findsOneWidget);
    expect(find.text('زربيان'), findsOneWidget);
  });
}
