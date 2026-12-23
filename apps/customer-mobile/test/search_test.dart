import 'package:dp_customer/core/l10n/text_search.dart';
import 'package:dp_customer/features/home/home_screen.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/harness.dart';
import 'support/shop_api.dart';

/// Search: stores and dishes on the search tab, products inside one store.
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

  late FakeBackend backend;

  Future<ShopApi> shop(WidgetTester tester, {bool withAddress = true}) async {
    backend = FakeBackend(refreshDelay: Duration.zero);
    final api = ShopApi(backend, withAddress: withAddress);
    if (withAddress) {
      backend.overrides['/api/v1/stores'] = (_) => reply(
        200,
        ok([
          ShopApi.store(ShopApi.storeId),
          {...ShopApi.store(ShopApi.otherStoreId), 'nameAr': 'بقالة الحي'},
        ]),
      );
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
    }
    await launch(tester, backend: backend, store: signedInStore());
    return api;
  }

  Future<void> type(WidgetTester tester, String text) async {
    await tester.enterText(find.byKey(const Key('search')), text);
    await settle(tester);
  }

  testWidgets('a store is found by its Arabic or English name and opened', (
    tester,
  ) async {
    await shop(tester);
    await tapKey(tester, 'home-search');
    expect(find.byType(StoreCard), findsNWidgets(2));
    expect(tester.testTextInput.isVisible, isTrue);

    await type(tester, 'بقاله');
    expect(find.byType(StoreCard), findsOneWidget);
    expect(find.text('بقالة الحي'), findsOneWidget);

    await type(tester, 'zurbian');
    await tapText(tester, 'بيت الزربيان');
    expect(find.byKey(const Key('search-menu')), findsOneWidget);
  });

  testWidgets('no match says so; clearing shows every store again', (
    tester,
  ) async {
    await shop(tester);
    await tapKey(tester, 'open-search');
    await type(tester, 'بيتزا');
    expect(find.text(ar.noStoreFound), findsOneWidget);
    await tapKey(tester, 'clear-search');
    expect(find.byType(StoreCard), findsNWidgets(2));
  });

  Map<String, Object?> dishes({int matchCount = 1}) => {
    'store': ShopApi.store(ShopApi.storeId),
    'matchCount': matchCount,
    'products': [ShopApi.product()],
  };

  testWidgets('a dish is found across stores and opens ready to order', (
    tester,
  ) async {
    await shop(tester);
    backend.overrides['/api/v1/products/search'] = (_) =>
        reply(200, ok([dishes()]));
    await tapKey(tester, 'open-search');
    await type(tester, 'زربيان');
    final asked = sent(backend, '/api/v1/products/search').single;
    expect(asked.queryParameters, containsPair('q', 'زربيان'));
    expect(asked.queryParameters, containsPair('lat', 12.7797));
    expect(find.text(ar.dishes), findsOneWidget);
    expect(find.text(ar.moreInStore(0)), findsNothing);
    await tester.ensureVisible(find.text('زربيان').last);
    await tapText(tester, 'Rice and lamb');
    expect(find.byKey(const Key('add-to-cart')), findsOneWidget);
  });

  testWidgets('typing asks once, for the last text; one letter asks nothing', (
    tester,
  ) async {
    await shop(tester);
    await tapKey(tester, 'open-search');
    await type(tester, 'ش');
    expect(sent(backend, '/api/v1/products/search'), isEmpty);
    for (final text in ['شا', 'شاو', 'شاور']) {
      await tester.enterText(find.byKey(const Key('search')), text);
      await tester.pump(const Duration(milliseconds: 100));
    }
    await settle(tester);
    expect(
      sent(
        backend,
        '/api/v1/products/search',
      ).map((r) => r.queryParameters['q']),
      ['شاور'],
    );
  });

  testWidgets('more matches open the store with its menu searched', (
    tester,
  ) async {
    await shop(tester);
    backend.overrides['/api/v1/products/search'] = (_) =>
        reply(200, ok([dishes(matchCount: 5)]));
    await tapKey(tester, 'open-search');
    await type(tester, 'rice');
    await tester.ensureVisible(find.text(ar.moreInStore(4)));
    await tapText(tester, ar.moreInStore(4));
    expect(find.widgetWithText(TextField, 'rice'), findsOneWidget);
    expect(find.text('زربيان'), findsOneWidget);
    expect(find.text('شاي عدني'), findsNothing);
  });

  testWidgets('when dishes fail, stores still show and dishes can be retried', (
    tester,
  ) async {
    await shop(tester);
    backend.overrides['/api/v1/products/search'] = (_) =>
        reply(500, failure('INTERNAL_ERROR'));
    await tapKey(tester, 'open-search');
    await type(tester, 'zurbian');
    expect(find.byType(StoreCard), findsOneWidget);
    expect(find.text(ar.retry), findsOneWidget);
    backend.overrides['/api/v1/products/search'] = (_) =>
        reply(200, ok([dishes()]));
    await tapText(tester, ar.retry);
    expect(find.text(ar.dishes), findsOneWidget);
  });

  testWidgets('without an address, search asks for one', (tester) async {
    await shop(tester, withAddress: false);
    await tapKey(tester, 'open-search');
    expect(find.text(ar.noAddressTitle), findsOneWidget);
  });

  testWidgets('a menu is searched; back returns to the whole menu', (
    tester,
  ) async {
    await shop(tester);
    await tapText(tester, 'بيت الزربيان');
    await tapKey(tester, 'search-menu');
    await type(tester, 'شاى');
    expect(find.text('شاي عدني'), findsOneWidget);
    expect(find.text('زربيان'), findsNothing);
    await type(tester, 'بيتزا');
    expect(find.text(ar.noProductFound), findsOneWidget);

    await tester.binding.handlePopRoute();
    await settle(tester);
    expect(find.byKey(const Key('search')), findsNothing);
    expect(find.byKey(const Key('search-menu')), findsOneWidget);
    expect(find.text('زربيان'), findsOneWidget);
  });
}
