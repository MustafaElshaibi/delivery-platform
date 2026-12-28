import 'package:dio/dio.dart';
import 'package:dp_customer/features/home/home_screen.dart';
import 'package:dp_customer/features/stores/kind_art.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/harness.dart';
import 'support/shop_api.dart';

/// T-MOBILE-010: the home by kind of store, and the stores of one kind, on the real Dio, router
/// and screens against a scripted API.
void main() {
  Map<String, Object?> kind(
    String code,
    String name,
    String nameAr, [
    String? icon,
  ]) => ShopApi.kind(code, name, nameAr, icon: icon);

  final restaurants = kind('RESTAURANT', 'Restaurant', 'مطعم');
  final groceries = kind('GROCERY', 'Grocery', 'بقالة');

  Map<String, Object?> numbered(
    int n, {
    bool open = true,
    Map<String, Object?>? opensNext,
    Map<String, Object?>? type,
    Map<String, Object?>? rating,
    String? minimum,
  }) => {
    ...ShopApi.store(
      '11111111-1111-4111-8111-${n.toString().padLeft(12, '0')}',
      open: open,
      type: type,
    ),
    'name': 'Store $n',
    'nameAr': null,
    'opensNext': opensNext,
    'rating': rating,
    'minimumOrderMinor': minimum,
  };

  ResponseBody page(List<Object?> stores, [String? next]) => reply(200, {
    'success': true,
    'data': stores,
    'meta': {'requestId': 'req-1', 'nextCursor': next},
  });

  Future<FakeBackend> open(
    WidgetTester tester, {
    required List<Object?> kinds,
    ResponseBody Function(RequestOptions r)? stores,
    List<Object?> orders = const [],
    Locale locale = const Locale('ar'),
  }) async {
    final backend = FakeBackend(refreshDelay: Duration.zero);
    ShopApi(backend);
    backend.overrides['/api/v1/store-types'] = (_) => reply(200, ok(kinds));
    backend.overrides['/api/v1/stores'] = (r) =>
        stores?.call(r) ?? page([numbered(1)]);
    backend.overrides['/api/v1/orders'] = (_) => reply(200, ok(orders));
    await launch(
      tester,
      backend: backend,
      store: signedInStore(),
      locale: locale,
    );
    return backend;
  }

  Iterable<Map<String, dynamic>> queries(FakeBackend b) =>
      sent(b, '/api/v1/stores').map((r) => r.queryParameters);

  testWidgets('several kinds: a picture grid, then what is open now', (
    tester,
  ) async {
    final backend = await open(tester, kinds: [restaurants, groceries]);

    expect(find.byKey(const Key('kind-RESTAURANT')), findsOneWidget);
    expect(find.byKey(const Key('kind-GROCERY')), findsOneWidget);
    expect(find.text('بقالة'), findsOneWidget);
    expect(find.byType(KindArt), findsNWidgets(2));
    expect(find.text(ar.openNowTitle), findsOneWidget);
    expect(find.byType(StoreCard), findsOneWidget);
    expect(find.byKey(const Key('filter-open')), findsNothing);
    expect(queries(backend).single, containsPair('openNow', true));
    expect(queries(backend).single, containsPair('limit', 20));
    // Arabic reads right to left.
    expect(
      Directionality.of(tester.element(find.byType(StoreCard))),
      TextDirection.rtl,
    );
  });

  testWidgets('one kind: no grid, its stores with the filters', (tester) async {
    final backend = await open(tester, kinds: [restaurants]);

    expect(find.byKey(const Key('kind-RESTAURANT')), findsNothing);
    expect(find.byType(StoreCard), findsOneWidget);
    expect(find.byKey(const Key('filter-open')), findsOneWidget);
    expect(find.byKey(const Key('filter-rating')), findsOneWidget);
    expect(queries(backend).single.containsKey('openNow'), isFalse);
  });

  testWidgets('a kind opens its own screen; the filters ask the server', (
    tester,
  ) async {
    final backend = await open(
      tester,
      locale: const Locale('en'),
      kinds: [restaurants, groceries],
      stores: (r) => r.queryParameters['minRating'] == null
          ? page([numbered(1)])
          : page([]),
    );

    await tapKey(tester, 'kind-GROCERY');
    expect(find.widgetWithText(AppBar, 'Grocery'), findsOneWidget);
    expect(queries(backend).last, containsPair('type', 'GROCERY'));

    await tapKey(tester, 'filter-open');
    expect(queries(backend).last, containsPair('openNow', true));
    await tapKey(tester, 'filter-rating');
    expect(queries(backend).last, containsPair('minRating', 4));
    expect(queries(backend).last, containsPair('openNow', true));
    expect(find.text(en.noMatchingStores), findsOneWidget);

    await tapText(tester, en.clearFilters);
    expect(find.byType(StoreCard), findsOneWidget);
    expect(
      tester
          .widget<FilterChip>(find.byKey(const Key('filter-rating')))
          .selected,
      isFalse,
    );
  });

  testWidgets(
    'scrolling reads the next page, and the position stays on return',
    (tester) async {
      final backend = await open(
        tester,
        kinds: [restaurants],
        stores: (r) => r.queryParameters['cursor'] == null
            ? page([for (var i = 1; i <= 20; i++) numbered(i)], 'next-1')
            // A store already shown is not shown twice.
            : page([numbered(20), for (var i = 21; i <= 25; i++) numbered(i)]),
      );
      expect(queries(backend), hasLength(1));

      await tester.scrollUntilVisible(
        find.text('Store 24'),
        300,
        scrollable: find.byType(Scrollable).first,
      );
      await settle(tester);
      expect(queries(backend), hasLength(2));
      expect(queries(backend).last, containsPair('cursor', 'next-1'));
      expect(find.text('Store 20').evaluate().length, lessThanOrEqualTo(1));

      final position = tester
          .state<ScrollableState>(find.byType(Scrollable).first)
          .position;
      final offset = position.pixels;
      await tapText(tester, 'Store 24');
      await tester.tap(find.byType(BackButton));
      await settle(tester);
      expect(position.pixels, offset);
      expect(find.text('Store 24'), findsOneWidget);
      expect(queries(backend), hasLength(2));
    },
  );

  testWidgets('a next page that fails is asked again only on request', (
    tester,
  ) async {
    var online = false;
    final backend = await open(
      tester,
      kinds: [restaurants],
      stores: (r) {
        if (r.queryParameters['cursor'] == null) {
          return page([for (var i = 1; i <= 4; i++) numbered(i)], 'next-1');
        }
        if (!online) {
          throw DioException(
            requestOptions: r,
            type: DioExceptionType.connectionError,
          );
        }
        return page([numbered(5)]);
      },
    );
    await tester.scrollUntilVisible(
      find.text(ar.errOffline),
      200,
      scrollable: find.byType(Scrollable).first,
    );
    await settle(tester);
    expect(queries(backend), hasLength(2));

    online = true;
    await tester.ensureVisible(find.text(ar.retry));
    await tester.pump();
    await tapText(tester, ar.retry);
    await tester.scrollUntilVisible(
      find.text('Store 5'),
      200,
      scrollable: find.byType(Scrollable).first,
    );
    expect(find.text('Store 5'), findsOneWidget);
  });

  testWidgets('pull to refresh reads the kinds and the stores again', (
    tester,
  ) async {
    final backend = await open(tester, kinds: [restaurants]);
    final kindsBefore = sent(backend, '/api/v1/store-types').length;

    await tester.fling(find.byType(StoreCard), const Offset(0, 400), 1000);
    await settle(tester);

    expect(sent(backend, '/api/v1/store-types').length, kindsBefore + 1);
    expect(queries(backend).length, greaterThan(1));
  });

  testWidgets('offline stores offer a retry', (tester) async {
    var online = false;
    await open(
      tester,
      kinds: [restaurants],
      stores: (r) => online
          ? page([numbered(1)])
          : throw DioException(
              requestOptions: r,
              type: DioExceptionType.connectionError,
            ),
    );
    expect(find.text(ar.errOffline), findsOneWidget);
    online = true;
    await tester.ensureVisible(find.text(ar.retry));
    await tester.pump();
    await tapText(tester, ar.retry);
    expect(find.byType(StoreCard), findsOneWidget);
  });

  testWidgets('an address no store serves yet says so', (tester) async {
    final backend = await open(tester, kinds: []);
    expect(find.text(ar.noStores), findsOneWidget);
    expect(queries(backend), isEmpty);
  });

  testWidgets('nothing open: the kinds stay, with a note', (tester) async {
    await open(
      tester,
      kinds: [restaurants, groceries],
      stores: (_) => page([]),
    );
    expect(find.byKey(const Key('kind-RESTAURANT')), findsOneWidget);
    expect(find.text(ar.nothingOpen), findsOneWidget);
  });

  testWidgets('a kind and an icon this version does not know are harmless', (
    tester,
  ) async {
    final future = {
      'code': 'FUTURE_KIND',
      'name': 'Future',
      'nameAr': 'مستقبل',
      'icon': 'hologram',
      'asksMissingItems': false,
    };
    await open(
      tester,
      kinds: [restaurants, kind('FUTURE_KIND', 'Future', 'مستقبل', 'hologram')],
      stores: (_) => page([numbered(1, type: future)]),
    );
    // The fallback pictures, in the grid and on the card.
    expect(
      tester.widgetList<KindArt>(find.byType(KindArt)).last.iconKey,
      'hologram',
    );
    expect(find.byIcon(Icons.storefront_rounded), findsOneWidget);
    await tapKey(tester, 'kind-FUTURE_KIND');
    expect(find.widgetWithText(AppBar, 'مستقبل'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('a closed card says when it opens', (tester) async {
    tester.view.physicalSize = const Size(1200, 3000);
    addTearDown(tester.view.reset);
    await open(
      tester,
      locale: const Locale('en'),
      kinds: [restaurants],
      stores: (_) => page([
        numbered(
          1,
          open: false,
          opensNext: {'inDays': 0, 'dayOfWeek': 3, 'time': '18:00'},
        ),
        numbered(
          2,
          open: false,
          opensNext: {'inDays': 2, 'dayOfWeek': 5, 'time': '09:00'},
        ),
        numbered(3, open: false),
      ]),
    );
    expect(find.text('Opens at \u206618:00\u2069'), findsOneWidget);
    expect(find.text('Opens Friday at \u206609:00\u2069'), findsOneWidget);
    expect(find.text(en.storeClosedNow), findsNWidgets(3));
  });

  testWidgets('the order on its way is shown, and opens', (tester) async {
    final summary = {
      'id': 'order-1',
      'orderNumber': '48213907',
      'storeId': ShopApi.storeId,
      'storeName': 'Zurbian House',
      'status': 'PREPARING',
      'customerStatus': 'PREPARING',
      'currency': 'YER',
      'payableMinor': '260000',
      'confirmedPayableMinor': '260000',
      ...ShopApi.listed,
      'deliveryWindow': null,
      'createdAt': '2026-11-27T10:00:00.000Z',
    };
    await open(
      tester,
      kinds: [restaurants],
      orders: [
        {...summary, 'id': 'old', 'status': 'COMPLETED'},
        summary,
      ],
    );
    expect(find.textContaining(ar.activeOrder), findsOneWidget);
    await tapKey(tester, 'active-order');
    expect(find.text(ar.orderTitle), findsOneWidget);
  });

  testWidgets('sign out is on the account screen and asks first', (
    tester,
  ) async {
    await open(tester, kinds: [restaurants]);
    expect(find.text(ar.signOut), findsNothing);

    await tapKey(tester, 'open-account');
    // The account list is longer than the screen.
    await tester.ensureVisible(find.byKey(const Key('account-sign-out')));
    await tester.pump();
    await tapKey(tester, 'account-sign-out');
    expect(find.text(ar.signOutConfirm), findsOneWidget);
    await tapText(tester, ar.cancel);
    expect(find.byKey(const Key('account-sign-out')), findsOneWidget);

    await tapKey(tester, 'account-sign-out');
    await tapKey(tester, 'sign-out-confirm');
    expect(find.text(ar.signInTitle), findsOneWidget);
  });

  testWidgets('a card leaves out what its list already says', (tester) async {
    final card = numbered(1, minimum: '150000');
    await open(
      tester,
      locale: const Locale('en'),
      kinds: [restaurants, groceries],
      stores: (_) => page([card]),
    );
    // Open now: the kind, not "open".
    expect(find.text('Restaurant'), findsNWidgets(2)); // grid and card
    expect(find.text(en.storeOpen), findsNothing);
    // The amount cannot break before its currency.
    expect(find.textContaining('1,500.00\u00a0YER'), findsOneWidget);
    expect(tester.getSize(find.byType(StoreCard)).height, lessThan(110));

    await tapKey(tester, 'kind-GROCERY');
    expect(find.text('Restaurant'), findsNothing);
    expect(find.text(en.storeOpen), findsOneWidget);
    expect(tester.getSize(find.byType(StoreCard)).height, lessThan(110));
  });

  testWidgets('a finished order is not announced', (tester) async {
    await open(tester, kinds: [restaurants]);
    expect(find.byKey(const Key('active-order')), findsNothing);
  });

  for (final language in ['ar', 'en']) {
    testWidgets('360 wide with 1.5x text fits, in $language', (tester) async {
      tester.view
        ..physicalSize = const Size(360, 740)
        ..devicePixelRatio = 1;
      tester.platformDispatcher.textScaleFactorTestValue = 1.5;
      addTearDown(tester.view.reset);
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
      final semantics = tester.ensureSemantics();
      final long = numbered(
        1,
        open: false,
        opensNext: {'inDays': 3, 'dayOfWeek': 3, 'time': '09:00'},
        rating: {'average': '4.8', 'count': 120},
        minimum: '150000',
      )..['name'] = 'The Long Named Family Kitchen of Crater';
      await open(
        tester,
        locale: Locale(language),
        kinds: [
          restaurants,
          groceries,
          kind('HOME_FOOD', 'Home food', 'مأكولات منزلية', 'home_kitchen'),
        ],
        stores: (_) => page([long]),
      );
      expect(tester.takeException(), isNull);
      // The grid's tiles are buttons named after their kind.
      expect(
        tester.getSemantics(find.byKey(const Key('kind-GROCERY'))),
        isSemantics(
          isButton: true,
          label: language == 'ar' ? 'بقالة' : 'Grocery',
        ),
      );
      final scrollable = find.byType(Scrollable).first;
      await tester.scrollUntilVisible(
        find.textContaining('Long Named'),
        100,
        scrollable: scrollable,
      );
      await tester.drag(scrollable, const Offset(0, -300));
      await settle(tester);
      expect(tester.takeException(), isNull);

      await tester.drag(scrollable, const Offset(0, 2000));
      await settle(tester);
      await tapKey(tester, 'kind-HOME_FOOD');
      expect(tester.takeException(), isNull);
      semantics.dispose();
    });
  }
}
