import 'package:dp_customer/app.dart';
import 'package:dp_customer/core/routing/gate.dart';
import 'package:dp_customer/core/routing/router.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/harness.dart';
import 'support/shop_api.dart';

/// T-DELIVERY-009 (D-025): the customer's delivery code on the order screen. The server returns
/// a code only in the response that issued it; asking again replaces it.
void main() {
  const orderId = 'order-1';

  Future<FakeBackend> openOrder(
    WidgetTester tester, {
    String? deliveryStatus = 'EN_ROUTE',
    bool pinRequired = true,
    String state = 'NOT_ISSUED',
    List<String> codes = const ['042715', '987654'],
    int maxIssues = 3,
  }) async {
    final backend = FakeBackend(refreshDelay: Duration.zero);
    ShopApi(backend);
    backend.overrides['/api/v1/orders/$orderId'] = (_) => reply(
      200,
      ok({
        ...ShopApi.order(orderId),
        'customerStatus': 'ON_THE_WAY',
        'deliveryStatus': deliveryStatus,
      }),
    );
    var issued = 0;
    var current = state;
    Map<String, Object?> view({String? pin}) => {
      'pinRequired': pinRequired,
      'confirmationId': pinRequired ? 'conf-1' : null,
      'state': pinRequired ? current : null,
      'expiresAt': current == 'ACTIVE' ? '2026-11-28T14:00:00.000Z' : null,
      'attemptsLeft': pinRequired ? 5 : null,
      'issuesLeft': pinRequired ? maxIssues - issued : null,
      'pin': ?pin,
    };
    backend.overrides['/api/v1/orders/$orderId/delivery-pin'] = (r) {
      if (r.method == 'POST') {
        current = 'ACTIVE';
        return reply(200, ok(view(pin: codes[issued++ % codes.length])));
      }
      return reply(200, ok(view()));
    };
    await launch(tester, backend: backend, store: signedInStore());
    final container = ProviderScope.containerOf(
      tester.element(find.byType(CustomerApp)),
    );
    container.read(routerProvider).go(Routes.order(orderId));
    await settle(tester);
    return backend;
  }

  int pinCalls(FakeBackend b, String method) => b.requests
      .where(
        (r) =>
            r.path == '/api/v1/orders/$orderId/delivery-pin' &&
            r.method == method,
      )
      .length;

  testWidgets('shows the code only after asking, and a new code replaces it', (
    tester,
  ) async {
    final backend = await openOrder(tester);
    expect(find.text(ar.pinTitle), findsOneWidget);
    expect(find.byKey(const Key('delivery-pin')), findsNothing);
    expect(pinCalls(backend, 'POST'), 0); // never issued just by opening

    await tapKey(tester, 'pin-show');
    expect(find.text('042715'), findsOneWidget);
    expect(find.text(ar.pinHint), findsOneWidget);
    // The refetch after issuing does not carry the code; the app keeps the one it was given.
    expect(pinCalls(backend, 'GET'), greaterThan(1));

    await tapKey(tester, 'pin-new');
    expect(find.text('987654'), findsOneWidget);
    expect(find.text('042715'), findsNothing);
    expect(pinCalls(backend, 'POST'), 2);
  });

  testWidgets(
    'the last allowed code stays shown, and no more can be asked for',
    (tester) async {
      final backend = await openOrder(tester, maxIssues: 1);
      await tapKey(tester, 'pin-show');
      expect(find.text('042715'), findsOneWidget);
      expect(find.byKey(const Key('pin-issue-limit')), findsOneWidget);
      expect(find.byKey(const Key('pin-new')), findsNothing);
      expect(pinCalls(backend, 'POST'), 1);
    },
  );

  testWidgets('an issued code this app does not know: offer a new one', (
    tester,
  ) async {
    await openOrder(tester, state: 'ACTIVE');
    expect(find.byKey(const Key('delivery-pin')), findsNothing);
    expect(find.byKey(const Key('pin-show')), findsOneWidget);
  });

  testWidgets('locked: support confirms; no code can be asked for', (
    tester,
  ) async {
    await openOrder(tester, state: 'LOCKED');
    expect(find.text(ar.pinLocked), findsOneWidget);
    expect(find.byKey(const Key('pin-show')), findsNothing);
  });

  testWidgets('an expired code says so and offers a new one', (tester) async {
    await openOrder(tester, state: 'EXPIRED');
    expect(find.text(ar.pinExpired), findsOneWidget);
    await tapKey(tester, 'pin-show');
    expect(find.text('042715'), findsOneWidget);
  });

  testWidgets('a delivery without a PIN shows no card', (tester) async {
    await openOrder(tester, pinRequired: false);
    expect(find.byKey(const Key('pin-card')), findsNothing);
  });

  testWidgets('before a courier is assigned nothing is asked', (tester) async {
    final backend = await openOrder(tester, deliveryStatus: 'SEARCHING');
    expect(find.byKey(const Key('pin-card')), findsNothing);
    expect(pinCalls(backend, 'GET'), 0);
  });
}
