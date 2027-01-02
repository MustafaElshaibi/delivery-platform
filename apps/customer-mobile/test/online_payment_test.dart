import 'package:dio/dio.dart';
import 'package:dp_customer/app.dart';
import 'package:dp_customer/core/external_apps.dart';
import 'package:dp_customer/core/l10n/app_strings.dart';
import 'package:dp_customer/core/routing/gate.dart';
import 'package:dp_customer/core/routing/router.dart';
import 'package:dp_customer/features/payment/payment_strings.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/harness.dart';
import 'support/shop_api.dart';

/// T-PAYMENT-010: choosing card at checkout, the payment page, and an order that waits for its
/// payment. The scripted server decides everything; coming back from the page proves nothing.
void main() {
  const orderId = 'order-1';
  const page = 'https://checkout.stripe.com/c/pay/cs_test_1';
  const t = PaymentStrings.en;

  late FakeBackend backend;
  late ShopApi api;
  late List<Uri> opened;
  late bool opens;
  late bool offered;
  late String orderStatus;
  late Map<String, Object?> payment;
  String? orderPayment;
  late List<ResponseBody Function()> startRefusals;
  late List<ResponseBody Function()> onlineQuoteRefusals;

  Map<String, Object?> attempt(String status) => {
    'id': 'att-1',
    'sequence': 1,
    'status': status,
    'sessionExpiresAt': null,
    'failureCode': null,
  };

  Future<void> start(
    WidgetTester tester, {
    Locale locale = const Locale('en'),
    bool toOrder = false,
    bool cards = true,
    ResponseBody Function()? cashRefusal,
  }) async {
    backend = FakeBackend(refreshDelay: Duration.zero);
    api = ShopApi(backend);
    opened = [];
    opens = true;
    offered = cards;
    orderStatus = 'AWAITING_PAYMENT';
    orderPayment = null;
    startRefusals = [];
    onlineQuoteRefusals = [];
    payment = {
      'paymentId': 'pay-1',
      'status': 'PENDING',
      'currency': 'YER',
      'amountMinor': '260000',
      'capturedMinor': '0',
      'paymentDeadline': DateTime.now()
          .add(const Duration(minutes: 30))
          .toUtc()
          .toIso8601String(),
      'attemptsRemaining': 3,
      'attempt': null,
    };
    api.cartStoreId = ShopApi.storeId;
    api.cartItems.add({
      'id': 'item-1',
      'productId': ShopApi.productId,
      'variantId': null,
      'optionIds': [ShopApi.optionSpicy],
      'quantity': 1,
    });
    backend.overrides['/api/v1/checkout/quote'] = (r) {
      final method = api.body(r)['paymentMethod'];
      if (method == 'CASH' && cashRefusal != null) return cashRefusal();
      if (method == 'ONLINE' && onlineQuoteRefusals.isNotEmpty) {
        return onlineQuoteRefusals.removeAt(0)();
      }
      return reply(
        201,
        ok({
          ...ShopApi.quote('q-${++api.quoteSeq}'),
          'paymentMethod': method,
          'onlineAvailable': offered,
        }),
      );
    };
    final place = backend.overrides['/api/v1/orders']!;
    backend.overrides['/api/v1/orders'] = (r) {
      final answer = place(r);
      backend.overrides['/api/v1/orders/$orderId'] = (_) => reply(
        200,
        ok({
          ...ShopApi.order(orderId),
          'paymentMethod': 'ONLINE',
          'status': orderStatus,
          if (orderPayment case final status?)
            'payment': {
              'method': 'ONLINE',
              'status': status,
              'expectedMinor': '260000',
            },
          'customerStatus': orderStatus == 'AWAITING_PAYMENT'
              ? 'COMPLETING_PAYMENT'
              : 'WAITING_FOR_STORE',
        }),
      );
      return answer;
    };
    backend.overrides['/api/v1/orders/$orderId/payment'] = (_) =>
        reply(200, ok(payment));
    backend.overrides['/api/v1/orders/$orderId/payment/checkout-session'] =
        (_) => startRefusals.isNotEmpty
        ? startRefusals.removeAt(0)()
        : reply(
            200,
            ok({'redirectUrl': page, 'expiresAt': null, 'attemptId': 'att-1'}),
          );
    if (toOrder) {
      // Answers at once; nothing to wait for.
      final _ = backend.overrides['/api/v1/orders']!(
        RequestOptions(
          path: '/api/v1/orders',
          method: 'POST',
          headers: {'Idempotency-Key': 'seed-key'},
        ),
      );
    }
    await launch(
      tester,
      backend: backend,
      store: signedInStore(),
      locale: locale,
      overrides: [
        paymentPageProvider.overrideWithValue((uri) async {
          opened.add(uri);
          return opens;
        }),
      ],
    );
    ProviderScope.containerOf(tester.element(find.byType(CustomerApp)))
        .read(routerProvider)
        .go(toOrder ? Routes.order(orderId) : Routes.checkout);
    await settle(tester);
  }

  Future<void> show(WidgetTester tester, String key) async {
    await tester.scrollUntilVisible(
      find.byKey(Key(key)),
      200,
      scrollable: find.byType(Scrollable).first,
    );
    await tester.ensureVisible(find.byKey(Key(key)));
    await settle(tester);
  }

  Future<void> comeBack(WidgetTester tester) async {
    for (final state in [
      AppLifecycleState.inactive,
      AppLifecycleState.hidden,
      AppLifecycleState.paused,
      AppLifecycleState.hidden,
      AppLifecycleState.inactive,
      AppLifecycleState.resumed,
    ]) {
      tester.binding.handleAppLifecycleStateChanged(state);
    }
    await settle(tester);
  }

  List<Object?> methods() => [
    for (final r in sent(backend, '/api/v1/checkout/quote'))
      body(r)['paymentMethod'],
  ];
  int starts() =>
      sent(backend, '/api/v1/orders/$orderId/payment/checkout-session').length;
  Map<String, Object?> placed() => body(
    sent(backend, '/api/v1/orders').lastWhere((r) => r.method == 'POST'),
  );

  testWidgets('without online payment nothing about cards is shown', (
    tester,
  ) async {
    await start(tester, cards: false);
    await show(tester, 'pays-with-unknown');
    expect(find.byKey(const Key('payment-method')), findsNothing);
    expect(find.text(en.placeOrder), findsOneWidget);
  });

  for (final (language, strings) in [
    ('ar', PaymentStrings.ar),
    ('en', PaymentStrings.en),
  ]) {
    testWidgets('card: a new quote, the order, then its page ($language)', (
      tester,
    ) async {
      await start(tester, locale: Locale(language));
      await show(tester, 'pay-card');
      await tapKey(tester, 'pay-card');
      expect(methods(), ['CASH', 'ONLINE']);
      expect(find.byKey(const Key('pays-with-exact')), findsNothing);

      await tapText(tester, strings.orderAndPay);
      expect(placed()['paymentMethod'], 'ONLINE');
      expect(placed()['quoteId'], 'q-2');
      expect(placed()['customerPaysWithMinor'], isNull);
      expect(opened, [Uri.parse(page)]);
      expect(find.byKey(const Key('order-payment')), findsOneWidget);
      expect(find.text(strings.title), findsOneWidget);
    });
  }

  testWidgets('back to cash asks for a cash quote and orders in cash', (
    tester,
  ) async {
    await start(tester);
    await show(tester, 'pay-card');
    await tapKey(tester, 'pay-card');
    await show(tester, 'pay-cash');
    await tapKey(tester, 'pay-cash');
    expect(methods(), ['CASH', 'ONLINE', 'CASH']);
    await tapText(tester, en.placeOrder);
    expect(placed()['paymentMethod'], 'CASH');
    expect(opened, isEmpty);
  });

  testWidgets('a refused card quote goes back to cash and says so', (
    tester,
  ) async {
    await start(tester);
    onlineQuoteRefusals.add(
      () => reply(422, failure('PAYMENT_METHOD_UNAVAILABLE')),
    );
    await show(tester, 'pay-card');
    await tapKey(tester, 'pay-card');
    expect(methods(), ['CASH', 'ONLINE', 'CASH']);
    expect(find.text(t.notNow), findsOneWidget);
    expect(find.text(en.placeOrder), findsOneWidget);
  });

  testWidgets('cash refused with card possible: card is chosen and said', (
    tester,
  ) async {
    await start(
      tester,
      cashRefusal: () => reply(
        422,
        failure(
          'CASH_ORDER_LIMIT',
          details: [
            {'field': 'alternative', 'issue': 'ONLINE'},
          ],
        ),
      ),
    );
    expect(methods(), ['CASH', 'ONLINE']);
    expect(find.byKey(const Key('method-notice')), findsOneWidget);
    expect(find.text(t.orderAndPay), findsOneWidget);
  });

  testWidgets('a page that does not open leaves the order with Pay now', (
    tester,
  ) async {
    await start(tester);
    opens = false;
    await show(tester, 'pay-card');
    await tapKey(tester, 'pay-card');
    await tapText(tester, t.orderAndPay);
    expect(find.byKey(const Key('pay-now')), findsOneWidget);
    await show(tester, 'pay-now');
    await tapKey(tester, 'pay-now');
    expect(find.text(t.cannotOpen), findsOneWidget);
    opens = true;
    await tapKey(tester, 'pay-now');
    expect(find.text(t.cannotOpen), findsNothing);
    expect(starts(), 3);
    expect(sent(backend, '/api/v1/orders').where((r) => r.method == 'POST'), [
      isNotNull,
    ]);
  });

  testWidgets('an address that is not https is never opened', (tester) async {
    await start(tester, toOrder: true);
    backend.overrides['/api/v1/orders/$orderId/payment/checkout-session'] =
        (_) => reply(
          200,
          ok({
            'redirectUrl': 'intent://pay',
            'expiresAt': null,
            'attemptId': 'att-1',
          }),
        );
    await show(tester, 'pay-now');
    await tapKey(tester, 'pay-now');
    expect(opened, isEmpty);
    expect(find.text(t.cannotOpen), findsOneWidget);
  });

  testWidgets('coming back asks the server until the order moves on', (
    tester,
  ) async {
    await start(tester, toOrder: true);
    await show(tester, 'pay-now');
    await tapKey(tester, 'pay-now');
    await comeBack(tester);
    // Nothing is claimed: the server still waits.
    expect(find.byKey(const Key('pay-now')), findsOneWidget);
    orderStatus = 'PLACED';
    await tester.pump(const Duration(seconds: 3));
    await settle(tester);
    expect(find.byKey(const Key('order-payment')), findsNothing);
    final asked = sent(backend, '/api/v1/orders/$orderId/payment').length;
    await tester.pump(const Duration(minutes: 1));
    expect(sent(backend, '/api/v1/orders/$orderId/payment').length, asked);
  });

  testWidgets('the checks after coming back end by themselves', (tester) async {
    await start(tester, toOrder: true);
    final before = sent(backend, '/api/v1/orders/$orderId/payment').length;
    await comeBack(tester);
    for (var i = 0; i < 40; i++) {
      await tester.pump(const Duration(seconds: 3));
    }
    expect(
      sent(backend, '/api/v1/orders/$orderId/payment').length - before,
      lessThanOrEqualTo(11),
    );
  });

  final states =
      <String, (Map<String, Object?> Function(), String? notice, bool pay)>{
        'failed': (() => {'attempt': attempt('FAILED')}, t.failed, true),
        'no attempts left': (
          () => {'attempt': attempt('FAILED'), 'attemptsRemaining': 0},
          t.exhausted,
          false,
        ),
        'last attempt still open': (
          () => {
            'status': 'REQUIRES_ACTION',
            'attempt': attempt('REQUIRES_ACTION'),
            'attemptsRemaining': 0,
          },
          null,
          true,
        ),
        'with the provider': (
          () => {'attempt': attempt('PENDING')},
          t.confirming,
          false,
        ),
        'unknown': (
          () => {'status': 'UNKNOWN', 'attempt': attempt('UNKNOWN')},
          t.confirming,
          true,
        ),
        'too late': (
          () => {'paymentDeadline': '2026-01-01T00:00:00.000Z'},
          t.windowClosed,
          false,
        ),
      };
  states.forEach((name, expected) {
    testWidgets('payment state: $name', (tester) async {
      final (change, notice, pay) = expected;
      await start(tester, toOrder: true);
      payment = {...payment, ...change()};
      await comeBack(tester);
      expect(
        find.byKey(const Key('pay-now')),
        pay ? findsOneWidget : findsNothing,
      );
      expect(
        find.byKey(const Key('payment-notice')),
        notice == null ? findsNothing : findsOneWidget,
      );
      if (notice != null) expect(find.text(notice), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
    });
  });

  testWidgets('the order page says paid once the money is confirmed', (
    tester,
  ) async {
    final s = AppStrings.forLocale(const Locale('en'));
    await start(tester, toOrder: true);
    await tester.scrollUntilVisible(
      find.text(t.paidOnline),
      200,
      scrollable: find.byType(Scrollable).first,
    );
    expect(find.text(s.total), findsOneWidget);
    expect(find.byKey(const Key('order-paid')), findsNothing);

    orderStatus = 'PLACED';
    orderPayment = 'CAPTURED';
    await comeBack(tester);
    await show(tester, 'order-paid');
    expect(find.text(t.paidByCard), findsOneWidget);
    expect(find.text('Total'), findsOneWidget);
    expect(find.text(s.total), findsNothing);
  });

  testWidgets('a refusal to start is said and the order is read again', (
    tester,
  ) async {
    await start(tester, toOrder: true);
    startRefusals.add(() => reply(409, failure('PAYMENT_START_REFUSED')));
    final reads = sent(backend, '/api/v1/orders/$orderId').length;
    await show(tester, 'pay-now');
    await tapKey(tester, 'pay-now');
    expect(find.text(t.startRefused), findsOneWidget);
    expect(opened, isEmpty);
    expect(sent(backend, '/api/v1/orders/$orderId').length, reads + 1);
  });

  testWidgets('fits a small phone with large text', (tester) async {
    tester.view.physicalSize = const Size(320, 640);
    tester.view.devicePixelRatio = 1;
    tester.platformDispatcher.textScaleFactorTestValue = 1.6;
    addTearDown(tester.view.reset);
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    await start(tester, locale: const Locale('ar'), toOrder: true);
    await show(tester, 'pay-now');
    expect(tester.takeException(), isNull);
  });
}
