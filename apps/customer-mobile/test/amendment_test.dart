import 'dart:async';

import 'package:dio/dio.dart';
import 'package:dp_customer/core/routing/gate.dart';
import 'package:dp_customer/core/routing/router.dart';
import 'package:dp_customer/features/orders/order_tracking.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/formatting.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/harness.dart';
import 'support/shop_api.dart';

/// Answering a changed order (D-015, T-ORDER-013), on a scripted API.
void main() {
  const orderId = 'order-1';
  const path = '/api/v1/orders/$orderId';
  const approvePath = '$path/amendment/approve';
  const declinePath = '$path/amendment/decline';
  final card = find.byKey(const Key('amendment-card'));
  final accept = find.byKey(const Key('amendment-accept'));
  final decline = find.byKey(const Key('amendment-decline'));
  final confirm = find.byKey(const Key('amendment-decline-confirm'));
  final refused = find.byKey(const Key('amendment-refused'));
  final cancelOrder = find.byKey(const Key('cancel-order'));
  final timeOver = find.byKey(const Key('amendment-time-over'));

  late FakeBackend backend;
  late DateTime now;
  late Map<String, Object?> order;
  late List<RequestOptions> sent;

  /// What the server does with the next answers; the default applies them.
  late List<Future<ResponseBody> Function(RequestOptions)> answers;

  Map<String, Object?> line(
    String id,
    String name,
    String nameAr,
    int quantity, {
    String? variant,
  }) => {
    'orderItemId': id,
    'productId': ShopApi.productId,
    'variantId': null,
    'productName': name,
    'productNameAr': nameAr,
    'variantName': variant,
    'options': [
      {'groupName': 'Spice', 'name': 'Spicy', 'priceMinor': '0'},
    ],
    'quantity': quantity,
    'unitPriceMinor': '100000',
    'lineTotalMinor': '${quantity * 100000}',
    'discountShareMinor': '0',
  };

  /// A pending proposal: two milk become one, the bread is removed, the rice stays.
  Map<String, Object?> proposal({
    String id = 'amendment-1',
    String onExpiry = 'CANCEL',
    Duration left = const Duration(minutes: 3),
    String discount = '0',
  }) => {
    'id': id,
    'deadlineAt': now.add(left).toUtc().toIso8601String(),
    'onExpiry': onExpiry,
    'proposedPayableMinor': '260000',
    'proposedDiscountMinor': discount,
    'lines': [
      for (final (itemId, quantity) in [('milk', 1), ('bread', 0), ('rice', 1)])
        {
          'orderItemId': itemId,
          'quantity': quantity,
          'lineTotalMinor': '${quantity * 100000}',
          'discountShareMinor': '0',
        },
    ],
  };

  void settleOrder({String status = 'PLACED', String? reason}) {
    order = {
      ...order,
      'status': status,
      'customerStatus': status == 'PLACED' ? 'WAITING_FOR_STORE' : 'CANCELLED',
      'pendingAmendment': null,
      'closedReason': reason,
    };
  }

  ResponseBody done(String to) => reply(
    200,
    ok({
      'orderId': orderId,
      'storeId': ShopApi.storeId,
      'from': 'PLACED',
      'to': to,
      'version': 3,
    }),
  );

  Future<void> open(
    WidgetTester tester, {
    Locale locale = const Locale('en'),
    Map<String, Object?> Function()? pending,
    String discount = '0',
    int exponent = 2,
    bool storeFails = false,
    String? route,
  }) async {
    // Tall by default: the order screen builds only what is near the view.
    tester.view
      ..physicalSize = const Size(800, 2400)
      ..devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    backend = FakeBackend(refreshDelay: Duration.zero);
    ShopApi(backend);
    now = DateTime.utc(2026, 11, 27, 10);
    sent = [];
    answers = [];
    order = {
      ...ShopApi.order(orderId),
      'customerStatus': 'ACTION_REQUIRED',
      'acceptanceDeadline': '2026-11-27T11:00:00.000Z',
      'items': [
        line('milk', 'Milk', 'حليب', 2, variant: '1 L'),
        line('bread', 'Bread', 'خبز', 1),
        line('rice', 'Rice', 'أرز', 1),
      ],
      'totals': {
        ...ShopApi.order(orderId)['totals']! as Map<String, Object?>,
        'discountMinor': discount,
        'payableMinor': '460000',
      },
      'pendingAmendment': (pending ?? proposal)(),
    };
    backend.overrides[path] = (_) => reply(200, ok(order));
    backend.overrides['/api/v1/stores/${ShopApi.storeId}'] = (_) => storeFails
        ? reply(500, failure('INTERNAL_ERROR'))
        : reply(
            200,
            ok({
              ...ShopApi.store(ShopApi.storeId),
              'currency': {'code': 'YER', 'exponent': exponent},
            }),
          );
    for (final answerPath in [approvePath, declinePath]) {
      backend.overrides[answerPath] = (o) {
        sent.add(o);
        if (answers.isNotEmpty) return answers.removeAt(0)(o);
        final declined = o.path == declinePath;
        settleOrder(
          status: declined ? 'CANCELLED' : 'PLACED',
          reason: declined ? 'AMENDMENT_DECLINED' : null,
        );
        return Future.value(done(declined ? 'CANCELLED' : 'PLACED'));
      };
    }
    await launch(
      tester,
      backend: backend,
      locale: locale,
      store: MemoryTokenStore(heldSession(1, expiresAt: DateTime.utc(2100))),
      overrides: [trackingClockProvider.overrideWithValue(() => now)],
    );
    final app = tester.element(find.byType(Scaffold).first);
    ProviderScope.containerOf(app)
        .read(routerProvider)
        .go(route ?? Routes.order(orderId));
    await settle(tester);
  }

  Future<void> press(WidgetTester tester, Finder finder) async {
    await tester.ensureVisible(finder);
    await tester.pump();
    await tester.tap(finder);
    await settle(tester);
  }

  String money(String minor, {int exponent = 2}) =>
      formatMoney(minor, exponent: exponent, currency: 'YER');

  bool enabled(WidgetTester tester, Finder finder) =>
      tester.widget<ButtonStyleButton>(finder).onPressed != null;

  Finder inCard(String text) =>
      find.descendant(of: card, matching: find.text(text));

  /// Lets the order be read again after time passed on screen.
  Future<void> pass(WidgetTester tester, Duration time) async {
    now = now.add(time);
    await tester.pump(time);
    await settle(tester);
  }

  for (final (locale, s, names, direction) in [
    (const Locale('ar'), ar, ('حليب', 'خبز', 'أرز'), TextDirection.rtl),
    (const Locale('en'), en, ('Milk', 'Bread', 'Rice'), TextDirection.ltr),
  ]) {
    testWidgets('shows what is missing and the new total in '
        '${locale.languageCode}', (tester) async {
      await open(tester, locale: locale);
      expect(card, findsOneWidget);
      expect(Directionality.of(tester.element(accept)), direction);
      expect(inCard(s.amTitle), findsOneWidget);
      expect(inCard(names.$1), findsOneWidget);
      expect(inCard('1 L · Spicy'), findsOneWidget);
      expect(inCard(s.amReduced(2, 1)), findsOneWidget);
      expect(inCard(names.$2), findsOneWidget);
      expect(inCard(s.amRemoved(1)), findsOneWidget);
      // The line that stays is not listed as missing.
      expect(inCard(names.$3), findsNothing);
      expect(inCard(money('460000')), findsOneWidget);
      expect(inCard(money('260000')), findsOneWidget);
      expect(inCard(s.amCurrentDiscount), findsNothing);
      expect(find.byKey(const Key('amendment-deadline')), findsOneWidget);
      expect(inCard(s.amIfCancel), findsOneWidget);
      expect(inCard(s.amMinimum), findsOneWidget);
      // Declining does what "Cancel order" does, so only one of them is offered.
      expect(cancelOrder, findsNothing);
    });
  }

  testWidgets('a screen reader hears the old and new quantity', (tester) async {
    final semantics = tester.ensureSemantics();
    await open(tester);
    expect(
      find.bySemanticsLabel(RegExp(en.amReducedSpoken(2, 1))),
      findsOneWidget,
    );
    semantics.dispose();
  });

  testWidgets('says what no answer does with each expiry action', (
    tester,
  ) async {
    await open(
      tester,
      pending: () => proposal(onExpiry: 'REMOVE_AND_CONTINUE'),
    );
    expect(inCard(en.amIfRemove), findsOneWidget);
    expect(inCard(en.amMinimum), findsOneWidget);
    expect(inCard(en.amIfCancel), findsNothing);
  });

  testWidgets('a deadline at the acceptance deadline ends the order', (
    tester,
  ) async {
    await open(
      tester,
      pending: () => proposal(
        onExpiry: 'REMOVE_AND_CONTINUE',
        left: const Duration(hours: 1),
      ),
    );
    expect(inCard(en.amIfExpires), findsOneWidget);
    expect(inCard(en.amIfRemove), findsNothing);
  });

  for (final (then, words) in [('5000', 'smaller'), ('0', 'gone')]) {
    testWidgets('a discount that gets $words is said', (tester) async {
      await open(
        tester,
        discount: '20000',
        pending: () => proposal(discount: then),
      );
      expect(inCard(money('20000')), findsOneWidget);
      expect(
        inCard(then == '0' ? en.amDiscountGone : en.amDiscountSmaller),
        findsOneWidget,
      );
    });
  }

  testWidgets('a currency without minor digits', (tester) async {
    await open(tester, exponent: 0);
    expect(inCard(money('460000', exponent: 0)), findsOneWidget);
    expect(inCard(money('260000', exponent: 0)), findsOneWidget);
  });

  testWidgets('no buttons without the amounts; cancelling stays', (
    tester,
  ) async {
    await open(tester, storeFails: true);
    expect(card, findsOneWidget);
    expect(inCard(en.amNoAmounts), findsOneWidget);
    expect(accept, findsNothing);
    expect(decline, findsNothing);
    expect(cancelOrder, findsOneWidget);
  });

  testWidgets('accepting sends the proposal that was shown', (tester) async {
    await open(tester);
    await press(tester, accept);
    expect(sent.single.path, approvePath);
    expect(sent.single.headers['Idempotency-Key'], isNotEmpty);
    expect(body(sent.single), {
      'expectedStatus': 'PLACED',
      'amendmentId': 'amendment-1',
    });
    expect(card, findsNothing);
    expect(refused, findsNothing);
    expect(cancelOrder, findsOneWidget);
  });

  testWidgets('declining asks once more and cancels the order', (tester) async {
    await open(tester);
    await press(tester, decline);
    expect(find.text(en.amDeclineBody), findsOneWidget);
    expect(sent, isEmpty);
    await press(tester, find.byKey(const Key('amendment-decline-back')));
    expect(confirm, findsNothing);
    expect(sent, isEmpty);

    await press(tester, decline);
    await press(tester, confirm);
    expect(sent.single.path, declinePath);
    expect(body(sent.single)['amendmentId'], 'amendment-1');
    expect(confirm, findsNothing);
    expect(card, findsNothing);
    expect(find.text(en.orderStatus('CANCELLED')), findsOneWidget);
    expect(find.text(en.closedReason('AMENDMENT_DECLINED')!), findsOneWidget);
  });

  for (final reason in [
    'AMENDMENT_RESPONSE_TIMEOUT',
    'UNAVAILABLE_CANCEL_POLICY',
    'UNAVAILABLE_NOTHING_REMAINS',
    'UNAVAILABLE_MINIMUM_NOT_MET',
  ]) {
    testWidgets('says why the order ended: $reason', (tester) async {
      await open(tester);
      // Accepting can still end the order (the server checks the minimum again).
      answers.add((_) {
        settleOrder(status: 'CANCELLED', reason: reason);
        return Future.value(done('CANCELLED'));
      });
      await press(tester, accept);
      expect(find.text(en.closedReason(reason)!), findsOneWidget);
    });
  }

  testWidgets('a second tap while accepting sends nothing', (tester) async {
    await open(tester);
    final answer = Completer<ResponseBody>();
    answers.add((_) => answer.future);
    await tester.ensureVisible(accept);
    await tester.pump();
    await tester.tap(accept);
    await tester.tap(accept, warnIfMissed: false);
    await settle(tester);
    await tester.tap(accept, warnIfMissed: false);
    await tester.tap(decline, warnIfMissed: false);
    await settle(tester);
    expect(sent, hasLength(1));
    expect(confirm, findsNothing);
    settleOrder();
    answer.complete(done('PLACED'));
    await settle(tester);
    expect(card, findsNothing);
  });

  testWidgets('a second tap while declining sends nothing', (tester) async {
    await open(tester);
    await press(tester, decline);
    final answer = Completer<ResponseBody>();
    answers.add((_) => answer.future);
    await tester.tap(confirm);
    await tester.tap(confirm, warnIfMissed: false);
    await settle(tester);
    expect(sent, hasLength(1));
    settleOrder(status: 'CANCELLED', reason: 'AMENDMENT_DECLINED');
    answer.complete(done('CANCELLED'));
    await settle(tester);
    expect(confirm, findsNothing);
  });

  Future<ResponseBody> lost(RequestOptions o) async => throw DioException(
    requestOptions: o,
    type: DioExceptionType.connectionError,
  );

  testWidgets('a lost answer: accepting again sends the same key and body', (
    tester,
  ) async {
    await open(tester);
    answers.add(lost);
    await press(tester, accept);
    expect(inCard(en.errOffline), findsOneWidget);
    expect(enabled(tester, accept), isTrue);
    await press(tester, accept);
    expect(sent, hasLength(2));
    expect(
      sent[1].headers['Idempotency-Key'],
      sent[0].headers['Idempotency-Key'],
    );
    expect(sent[1].data, sent[0].data);
    expect(card, findsNothing);
  });

  testWidgets('a lost answer: declining from a reopened sheet keeps the key', (
    tester,
  ) async {
    await open(tester);
    await press(tester, decline);
    answers.add(lost);
    await press(tester, confirm);
    expect(find.text(en.errOffline), findsOneWidget);
    await press(tester, find.byKey(const Key('amendment-decline-back')));
    await press(tester, decline);
    await press(tester, confirm);
    expect(
      sent[1].headers['Idempotency-Key'],
      sent[0].headers['Idempotency-Key'],
    );
    expect(card, findsNothing);
  });

  for (final code in [
    'AMENDMENT_NOT_PENDING',
    'AMENDMENT_CHANGED',
    'AMENDMENT_DEADLINE_PASSED',
    'ACCEPTANCE_DEADLINE_PASSED',
    'ORDER_STATE_CONFLICT',
  ]) {
    for (final declining in [false, true]) {
      final action = declining ? 'declining' : 'accepting';
      testWidgets('$code while $action is said and the order read again', (
        tester,
      ) async {
        await open(tester);
        answers.add((_) {
          // What the server holds now, by the refusal.
          if (code == 'AMENDMENT_CHANGED') {
            order = {...order, 'pendingAmendment': proposal(id: 'amendment-2')};
          } else if (!code.endsWith('DEADLINE_PASSED')) {
            settleOrder();
          }
          return Future.value(reply(409, failure(code)));
        });
        final reads = backend.requests.where((r) => r.path == path).length;
        if (declining) {
          await press(tester, decline);
          await press(tester, confirm);
        } else {
          await press(tester, accept);
        }
        expect(confirm, findsNothing);
        expect(
          backend.requests.where((r) => r.path == path).length,
          greaterThan(reads),
        );
        await tester.ensureVisible(refused);
        expect(find.text(en.amendmentRefusal(code)!), findsOneWidget);
        if (code.endsWith('DEADLINE_PASSED')) {
          // The sweeper has not run yet: the proposal is still there but cannot be answered.
          expect(timeOver, findsOneWidget);
          expect(enabled(tester, accept), isFalse);
          expect(enabled(tester, decline), isFalse);
        } else if (code == 'AMENDMENT_CHANGED') {
          expect(enabled(tester, accept), isTrue);
          await press(tester, accept);
          expect(body(sent.last)['amendmentId'], 'amendment-2');
          expect(
            sent.last.headers['Idempotency-Key'],
            isNot(sent.first.headers['Idempotency-Key']),
          );
        } else {
          expect(card, findsNothing);
        }
      });
    }
  }

  testWidgets('the deadline passes on screen', (tester) async {
    await open(tester);
    final reads = backend.requests.where((r) => r.path == path).length;
    await pass(tester, const Duration(minutes: 3, seconds: 1));
    expect(
      backend.requests.where((r) => r.path == path).length,
      greaterThan(reads),
    );
    expect(timeOver, findsOneWidget);
    expect(enabled(tester, accept), isFalse);
    expect(enabled(tester, decline), isFalse);
    // The ordinary button comes back: nothing else can be pressed here.
    expect(cancelOrder, findsOneWidget);
  });

  testWidgets('a phone running ahead does not block the answer', (
    tester,
  ) async {
    await open(
      tester,
      pending: () => proposal(left: const Duration(minutes: -5)),
    );
    expect(timeOver, findsNothing);
    expect(enabled(tester, accept), isTrue);
  });

  testWidgets('the deadline passing under the sheet stops it', (tester) async {
    await open(tester);
    await press(tester, decline);
    await pass(tester, const Duration(minutes: 4));
    expect(find.text(en.amSheetStale), findsOneWidget);
    expect(enabled(tester, confirm), isFalse);
    expect(sent, isEmpty);
  });

  testWidgets('a new proposal is not answered by the old sheet', (
    tester,
  ) async {
    await open(tester);
    await press(tester, decline);
    order = {...order, 'pendingAmendment': proposal(id: 'amendment-2')};
    realtime.emit('order.status_changed', {'orderId': orderId});
    await settle(tester);
    expect(find.text(en.amSheetStale), findsOneWidget);
    expect(enabled(tester, confirm), isFalse);
    await tester.tap(confirm, warnIfMissed: false);
    await settle(tester);
    expect(sent, isEmpty);
    await press(tester, find.byKey(const Key('amendment-decline-back')));
    await press(tester, accept);
    expect(body(sent.single)['amendmentId'], 'amendment-2');
  });

  for (final declining in [false, true]) {
    final action = declining ? 'declining' : 'accepting';
    testWidgets('the screen is left while $action', (tester) async {
      await open(tester);
      final answer = Completer<ResponseBody>();
      answers.add((_) => answer.future);
      if (declining) {
        await press(tester, decline);
        await press(tester, confirm);
      } else {
        await press(tester, accept);
      }
      final app = tester.element(find.byType(Scaffold).first);
      final router = ProviderScope.containerOf(app).read(routerProvider);
      router.go(Routes.home);
      await settle(tester);
      settleOrder();
      answer.complete(done('PLACED'));
      await settle(tester);
      expect(tester.takeException(), isNull);
      router.go(Routes.order(orderId));
      await settle(tester);
      expect(card, findsNothing);
    });
  }

  for (final locale in const [Locale('ar'), Locale('en')]) {
    for (final dark in [false, true]) {
      testWidgets('200% text on a small phone, ${locale.languageCode}, '
          '${dark ? 'dark' : 'light'}', (tester) async {
        tester.platformDispatcher.textScaleFactorTestValue = 2;
        addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
        tester.platformDispatcher.platformBrightnessTestValue = dark
            ? Brightness.dark
            : Brightness.light;
        addTearDown(tester.platformDispatcher.clearPlatformBrightnessTestValue);
        await open(
          tester,
          locale: locale,
          discount: '20000',
          pending: () => proposal(onExpiry: 'REMOVE_AND_CONTINUE'),
        );
        // Shrunk on the order screen: the home page before it is not under test here.
        tester.view.physicalSize = const Size(320, 568);
        await settle(tester);
        // Any overflow fails the test by itself.
        for (final finder in [accept, decline]) {
          await tester.scrollUntilVisible(
            finder,
            200,
            scrollable: find.byType(Scrollable).first,
          );
          await tester.pump();
        }
        await press(tester, decline);
        await tester.ensureVisible(confirm);
        await tester.pump();
        expect(confirm.hitTestable(), findsOneWidget);
        expect(tester.takeException(), isNull);
      });
    }
  }

  Map<String, Object?> summary(String id, String customerStatus) => {
    'id': id,
    'orderNumber': '48213907',
    'storeId': ShopApi.storeId,
    'storeName': 'Zurbian House',
    'status': 'PLACED',
    'customerStatus': customerStatus,
    'currency': 'YER',
    'payableMinor': '260000',
    'confirmedPayableMinor': '260000',
    ...ShopApi.listed,
    'deliveryWindow': null,
    'createdAt': '2026-11-27T10:00:00.000Z',
  };

  void listOrders() => backend.overrides['/api/v1/orders'] = (_) => reply(
    200,
    ok([
      summary('order-2', 'WAITING_FOR_STORE'),
      summary(orderId, 'ACTION_REQUIRED'),
    ]),
  );

  testWidgets('the order list marks the order that waits and opens it', (
    tester,
  ) async {
    await open(tester, route: Routes.home);
    listOrders();
    final app = tester.element(find.byType(Scaffold).first);
    ProviderScope.containerOf(app).read(routerProvider).go(Routes.orders);
    await settle(tester);
    expect(find.byKey(const Key('order-action-required')), findsOneWidget);
    expect(find.text(en.orderStatus('ACTION_REQUIRED')), findsOneWidget);
    await press(tester, find.byKey(const Key('order-row-$orderId')));
    expect(card, findsOneWidget);
  });

  testWidgets('the home card shows the order that waits, before newer ones', (
    tester,
  ) async {
    await open(tester);
    listOrders();
    final app = tester.element(find.byType(Scaffold).first);
    ProviderScope.containerOf(app).read(routerProvider).go(Routes.home);
    await settle(tester);
    expect(
      find.byKey(const Key('active-order-action-required')),
      findsOneWidget,
    );
    await press(tester, find.byKey(const Key('active-order')));
    expect(card, findsOneWidget);
  });

  for (final type in ['ORDER_AMENDMENT_REQUESTED', 'ORDER_REVISED']) {
    testWidgets('the $type notification is listed and opens the order', (
      tester,
    ) async {
      await open(tester, route: Routes.home);
      backend.overrides['/api/v1/me/notifications'] = (_) => reply(
        200,
        ok({
          'items': [
            {
              'id': 'n-1',
              'type': type,
              'data': {'orderId': orderId},
              'readAt': '2026-11-27T10:00:00.000Z',
              'createdAt': '2026-11-27T10:00:00.000Z',
            },
          ],
          'nextCursor': null,
          'unreadCount': 0,
        }),
      );
      final app = tester.element(find.byType(Scaffold).first);
      ProviderScope.containerOf(app)
          .read(routerProvider)
          .go(Routes.notifications);
      await settle(tester);
      await press(tester, find.text(en.notificationText(type)!));
      expect(card, findsOneWidget);
    });
  }
}
