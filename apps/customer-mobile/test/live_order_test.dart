import 'package:dp_customer/app.dart';
import 'package:dp_customer/core/routing/gate.dart';
import 'package:dp_customer/core/routing/router.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'support/harness.dart';
import 'support/shop_api.dart';

/// T-MOBILE-004 (part) with T-RT-002: an open order follows its status over the live connection,
/// and a reconnect resyncs it; events for other orders change nothing.
void main() {
  const orderId = 'order-1';

  Future<(FakeBackend, List<String>)> openOrder(WidgetTester tester) async {
    final backend = FakeBackend(refreshDelay: Duration.zero);
    ShopApi(backend);
    final status = <String>['WAITING_FOR_STORE'];
    var fetches = 0;
    backend.overrides['/api/v1/orders/$orderId'] = (_) {
      fetches++;
      return reply(
        200,
        ok({...ShopApi.order(orderId), 'customerStatus': status.last}),
      );
    };
    await launch(tester, backend: backend, store: signedInStore());
    await tester.runAsync(realtime.connect);
    final container = ProviderScope.containerOf(
      tester.element(find.byType(CustomerApp)),
    );
    container.read(routerProvider).go(Routes.order(orderId));
    await settle(tester);
    expect(fetches, greaterThan(0));
    return (backend, status);
  }

  int orderFetches(FakeBackend backend) =>
      backend.requests.where((r) => r.path == '/api/v1/orders/$orderId').length;

  testWidgets('a status event for this order shows the new status at once', (
    tester,
  ) async {
    final (_, status) = await openOrder(tester);
    expect(find.text(ar.orderStatus('WAITING_FOR_STORE')), findsOneWidget);
    // The order number from the API, not a reference made from the id.
    expect(find.text(ar.orderNumber('\u2066#48213907\u2069')), findsOneWidget);

    status.add('ON_THE_WAY');
    realtime.emit('delivery.status_changed', {
      'deliveryId': 'd1',
      'orderId': orderId,
      'status': 'EN_ROUTE',
    });
    await settle(tester);

    expect(find.text(ar.orderStatus('ON_THE_WAY')), findsOneWidget);
  });

  testWidgets('an event for another order does not refetch this one', (
    tester,
  ) async {
    final (backend, _) = await openOrder(tester);
    final before = orderFetches(backend);

    realtime.emit('order.status_changed', {
      'orderId': 'someone-elses-order',
      'status': 'READY',
    });
    await settle(tester);

    expect(orderFetches(backend), before);
  });

  testWidgets('a reconnect resyncs the open order', (tester) async {
    final (backend, status) = await openOrder(tester);
    final before = orderFetches(backend);

    status.add('ON_THE_WAY');
    realtime.drop();
    await tester.runAsync(realtime.connect);
    await settle(tester);

    expect(orderFetches(backend), greaterThan(before));
    expect(find.text(ar.orderStatus('ON_THE_WAY')), findsOneWidget);
  });
}
