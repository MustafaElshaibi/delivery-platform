import 'package:dp_customer/features/home/home_strings.dart';
import 'package:dp_customer/features/orders/order_updates.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/harness.dart';
import 'support/shop_api.dart';

/// T-DESIGN-007: offers near the customer, the order on its road, its updates with times, and
/// the richer order list.
void main() {
  final h = HomeStrings.en;
  late FakeBackend backend;

  Map<String, Object?> summary(
    String id, {
    String status = 'COMPLETED',
    String customerStatus = 'DELIVERED',
    String icon = 'restaurant',
    String? readyAround,
  }) => {
    'id': id,
    'orderNumber': '48213907',
    'storeId': ShopApi.storeId,
    'storeName': 'Store of $id',
    'status': status,
    'customerStatus': customerStatus,
    'currency': 'YER',
    'payableMinor': '260000',
    'confirmedPayableMinor': '260000',
    ...ShopApi.listed,
    'storeNameAr': null,
    'storeIcon': icon,
    'readyAround': readyAround,
    'deliveryWindow': null,
    'createdAt': '2026-11-27T10:00:00.000Z',
  };

  Future<void> start(
    WidgetTester tester, {
    List<Object?> orders = const [],
    void Function(ShopApi api)? before,
  }) async {
    tester.view.physicalSize = const Size(1200, 3600);
    addTearDown(tester.view.reset);
    backend = FakeBackend(refreshDelay: Duration.zero);
    final api = ShopApi(backend);
    backend.overrides['/api/v1/orders'] = (_) => reply(200, ok(orders));
    before?.call(api);
    await launch(
      tester,
      backend: backend,
      store: signedInStore(),
      locale: const Locale('en'),
    );
  }

  Map<String, Object?> offered(String id, {bool open = true}) => {
    'store': ShopApi.store(id, open: open),
    'offer': {'id': 'offer-$id', 'name': 'Deal of $id', 'nameAr': null},
  };

  testWidgets('offers: a row of open stores, a tag in the list', (
    tester,
  ) async {
    await start(
      tester,
      before: (_) => backend.overrides['/api/v1/store-offers'] = (_) => reply(
        200,
        ok([offered(ShopApi.storeId), offered('closed-one', open: false)]),
      ),
    );
    expect(find.text(h.offersNear), findsOneWidget);
    expect(find.byKey(const Key('offer-${ShopApi.storeId}')), findsOneWidget);
    expect(find.byKey(const Key('offer-closed-one')), findsNothing);
    // In the row, and on the store's card in the list.
    expect(find.text('Deal of ${ShopApi.storeId}'), findsNWidgets(2));
    expect(tester.takeException(), isNull);
  });

  testWidgets('no offers, or none that can be read: the home is as before', (
    tester,
  ) async {
    await start(
      tester,
      before: (_) =>
          backend.overrides['/api/v1/store-offers'] = (_) =>
              reply(500, failure('INTERNAL_ERROR')),
    );
    expect(find.text(h.offersNear), findsNothing);
    expect(find.byKey(const Key('home-search')), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('the search hint takes turns, and says one thing aloud', (
    tester,
  ) async {
    await start(tester);
    expect(find.text(en.searchHint), findsOneWidget);
    expect(find.bySemanticsLabel(en.searchHint), findsWidgets);
    await tester.pump(const Duration(seconds: 3));
    await tester.pump(const Duration(milliseconds: 10));
    await tester.pump(const Duration(seconds: 1));
    expect(find.text(en.searchHint), findsNothing);
    expect(find.bySemanticsLabel(en.searchHint), findsWidgets);
  });

  testWidgets('the home shows the order on its road and when it is ready', (
    tester,
  ) async {
    await start(
      tester,
      orders: [
        summary(
          'order-1',
          status: 'PREPARING',
          customerStatus: 'BEING_PREPARED',
          readyAround: '2026-11-27T10:40:00.000Z',
        ),
      ],
    );
    expect(find.text(en.orderStatus('BEING_PREPARED')), findsOneWidget);
    expect(tester.widget<JourneyTrack>(find.byType(JourneyTrack)).step, 1);
    expect(find.textContaining('Ready at the store around'), findsOneWidget);
  });

  testWidgets('the list: by kind of store, with the items on request', (
    tester,
  ) async {
    await start(
      tester,
      orders: [
        summary('food'),
        summary('shop', icon: 'grocery'),
        summary('now', status: 'PLACED', customerStatus: 'WAITING_FOR_STORE'),
      ],
    );
    await tapKey(tester, 'open-orders');
    expect(find.text('Store of food'), findsOneWidget);
    expect(find.textContaining('2,600.00'), findsNWidgets(3));
    // Only an order that ended can be ordered again.
    expect(find.byKey(const Key('order-again')), findsNWidgets(2));

    expect(find.text('2 × Zurbian'), findsNothing);
    expect(find.text(h.items(3)), findsNWidgets(3));
    await tapKey(tester, 'order-items-food');
    expect(find.text('2 × Zurbian'), findsOneWidget);

    await tapKey(tester, 'orders-shops');
    expect(find.text('Store of food'), findsNothing);
    expect(find.text('Store of shop'), findsOneWidget);
    await tapKey(tester, 'orders-food');
    expect(find.text('Store of food'), findsOneWidget);
    expect(find.text('Store of shop'), findsNothing);
  });

  testWidgets('one kind of store only: nothing to choose', (tester) async {
    await start(tester, orders: [summary('a'), summary('b')]);
    await tapKey(tester, 'open-orders');
    expect(find.byKey(const Key('orders-all')), findsNothing);
  });

  group('one order', () {
    Map<String, Object?> state(String status, String customerStatus) => {
      ...ShopApi.order('order-1'),
      'status': status,
      'customerStatus': customerStatus,
    };

    Future<void> openOrder(WidgetTester tester, Map<String, Object?> o) async {
      await start(
        tester,
        orders: [
          summary(
            'order-1',
            status: o['status']! as String,
            customerStatus: o['customerStatus']! as String,
          ),
        ],
        before: (_) =>
            backend.overrides['/api/v1/orders/order-1'] = (_) =>
                reply(200, ok(o)),
      );
      await tapKey(tester, 'open-orders');
      await tapKey(tester, 'order-row-order-1');
    }

    testWidgets('updates: what passed with its time, then what is ahead', (
      tester,
    ) async {
      await openOrder(tester, state('PREPARING', 'BEING_PREPARED'));
      backend.overrides['/api/v1/orders/order-1/timeline'] = (_) => reply(
        200,
        ok([
          {'step': 'PLACED', 'at': '2026-11-27T10:00:00.000Z'},
          {'step': 'ACCEPTED', 'at': '2026-11-27T10:02:00.000Z'},
          {'step': 'PREPARING', 'at': '2026-11-27T10:03:00.000Z'},
          {'step': 'A_LATER_VERSION', 'at': '2026-11-27T10:04:00.000Z'},
        ]),
      );
      await tapKey(tester, 'order-updates');
      expect(find.text(h.updatesTitle), findsOneWidget);
      String text(String step) => timelineText(step, english: true)!;
      for (final step in [
        'PLACED',
        'ACCEPTED',
        'PREPARING',
        'COURIER_FOUND',
        'READY',
        'ON_THE_WAY',
        'DELIVERED',
      ]) {
        expect(
          find.descendant(
            of: find.byType(BottomSheet),
            matching: find.text(text(step)),
          ),
          findsOneWidget,
          reason: step,
        );
      }
      expect(
        tester.getTopLeft(find.text(text('PREPARING')).last).dy,
        lessThan(tester.getTopLeft(find.text(text('COURIER_FOUND'))).dy),
      );
      expect(tester.takeException(), isNull);
    });

    testWidgets('updates that cannot be read offer another try', (
      tester,
    ) async {
      await openOrder(tester, state('PREPARING', 'BEING_PREPARED'));
      backend.overrides['/api/v1/orders/order-1/timeline'] = (_) =>
          reply(500, failure('INTERNAL_ERROR'));
      await tapKey(tester, 'order-updates');
      expect(find.text(h.updatesFailed), findsOneWidget);
      backend.overrides['/api/v1/orders/order-1/timeline'] = (_) => reply(
        200,
        ok([
          {'step': 'PLACED', 'at': '2026-11-27T10:00:00.000Z'},
        ]),
      );
      await tapText(tester, en.retry);
      expect(find.text(timelineText('PLACED', english: true)!), findsOneWidget);
    });

    testWidgets('an arrival is celebrated when it happens, not afterwards', (
      tester,
    ) async {
      final celebration = find.byKey(const Key('celebration'));
      await openOrder(tester, state('READY', 'ON_THE_WAY'));
      expect(celebration, findsNothing);
      backend.overrides['/api/v1/orders/order-1'] = (_) =>
          reply(200, ok(state('COMPLETED', 'DELIVERED')));
      realtime.emit('order.status_changed', {'orderId': 'order-1'});
      await settle(tester);
      expect(celebration, findsOneWidget);
      await tester.pump(const Duration(seconds: 3));
      await tester.pump();
      expect(celebration, findsNothing);
    });

    testWidgets('an order opened after its arrival is quiet', (tester) async {
      await openOrder(tester, state('COMPLETED', 'DELIVERED'));
      expect(find.byKey(const Key('celebration')), findsNothing);
    });
  });

  test('what is ahead: nothing that was skipped, nothing after the end', () {
    expect(stepsAhead({'PLACED'}), [
      'ACCEPTED',
      'COURIER_FOUND',
      'PREPARING',
      'READY',
      'ON_THE_WAY',
      'DELIVERED',
    ]);
    expect(stepsAhead({'PLACED', 'ACCEPTED', 'READY'}), [
      'COURIER_FOUND',
      'ON_THE_WAY',
      'DELIVERED',
    ]);
    expect(stepsAhead({'PLACED', 'ON_THE_WAY'}), ['DELIVERED']);
    expect(stepsAhead({'PLACED', 'ENDED'}), isEmpty);
    expect(stepsAhead({'DELIVERED'}), isEmpty);
  });

  test('Arabic counts items the Arabic way', () {
    final ar = HomeStrings.ar;
    expect(ar.items(1), 'منتج واحد');
    expect(ar.items(2), 'منتجان');
    expect(ar.items(5), '5 منتجات');
    expect(ar.items(11), '11 منتجاً');
    expect(ar.items(103), '103 منتجات');
  });
}
