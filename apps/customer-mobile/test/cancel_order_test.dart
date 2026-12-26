import 'dart:async';

import 'package:dio/dio.dart';
import 'package:dp_customer/core/routing/gate.dart';
import 'package:dp_customer/core/routing/router.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/harness.dart';
import 'support/shop_api.dart';

/// Cancelling before the store accepts (D-007), on a scripted API.
void main() {
  const orderId = 'order-1';
  const path = '/api/v1/orders/$orderId';
  final button = find.byKey(const Key('cancel-order'));
  final confirm = find.byKey(const Key('cancel-confirm'));
  const transition = {
    'orderId': orderId,
    'storeId': ShopApi.storeId,
    'from': 'PLACED',
    'to': 'CANCELLED',
    'version': 2,
  };

  late FakeBackend backend;
  late String status;
  late String customerStatus;
  late List<RequestOptions> sent;

  /// What the server does with the next cancel requests; the default cancels.
  late List<Future<ResponseBody> Function(RequestOptions)> answers;

  void cancelled() {
    status = 'CANCELLED';
    customerStatus = 'CANCELLED';
  }

  Future<void> open(
    WidgetTester tester, {
    String start = 'PLACED',
    Locale locale = const Locale('ar'),
  }) async {
    backend = FakeBackend(refreshDelay: Duration.zero);
    ShopApi(backend);
    status = start;
    customerStatus = 'WAITING_FOR_STORE';
    sent = [];
    answers = [];
    backend.overrides[path] = (_) => reply(
      200,
      ok({
        ...ShopApi.order(orderId),
        'status': status,
        'customerStatus': customerStatus,
        // As the server says it for an order for now (D-007).
        'customerCanCancel': status == 'PLACED' || status == 'AWAITING_PAYMENT',
      }),
    );
    backend.overrides['$path/cancel'] = (o) {
      sent.add(o);
      if (answers.isNotEmpty) return answers.removeAt(0)(o);
      cancelled();
      return Future.value(reply(200, ok(transition)));
    };
    await launch(
      tester,
      backend: backend,
      locale: locale,
      store: MemoryTokenStore(heldSession(1, expiresAt: DateTime.utc(2100))),
    );
    final app = tester.element(find.byType(Scaffold).first);
    ProviderScope.containerOf(app)
        .read(routerProvider)
        .go(Routes.order(orderId));
    await settle(tester);
  }

  Future<void> press(WidgetTester tester, Finder finder) async {
    await tester.ensureVisible(finder);
    await tester.pump();
    await tester.tap(finder);
    await settle(tester);
  }

  for (final shown in ['AWAITING_PAYMENT', 'PLACED']) {
    testWidgets('offered while $shown', (tester) async {
      await open(tester, start: shown);
      expect(button, findsOneWidget);
    });
  }

  for (final hidden in [
    'ACCEPTED',
    'PREPARING',
    'READY',
    'COMPLETED',
    'REJECTED',
    'EXPIRED',
    'CANCELLED',
    'FULFILLMENT_FAILED',
  ]) {
    testWidgets('not offered when $hidden', (tester) async {
      await open(tester, start: hidden);
      expect(find.text('Zurbian House'), findsOneWidget);
      expect(button, findsNothing);
    });
  }

  for (final (locale, s, direction) in [
    (const Locale('ar'), ar, TextDirection.rtl),
    (const Locale('en'), en, TextDirection.ltr),
  ]) {
    testWidgets('confirms in ${locale.languageCode} that there is no fee', (
      tester,
    ) async {
      await open(tester, locale: locale);
      await press(tester, button);
      expect(find.text(s.cancelOrderNoFee), findsOneWidget);
      expect(Directionality.of(tester.element(confirm)), direction);
      expect(sent, isEmpty);

      await press(tester, find.byKey(const Key('cancel-keep')));
      expect(confirm, findsNothing);
      expect(sent, isEmpty);

      await press(tester, button);
      await press(tester, confirm);
      expect(confirm, findsNothing);
      expect(sent.single.headers['Idempotency-Key'], isNotEmpty);
      expect(sent.single.data, contains('"expectedStatus":"PLACED"'));
      expect(find.text(s.orderStatus('CANCELLED')), findsOneWidget);
      expect(button, findsNothing);
    });
  }

  testWidgets('the store accepted first: says so, refreshes, offers support', (
    tester,
  ) async {
    await open(tester);
    await press(tester, button);
    answers.add((_) {
      status = 'ACCEPTED';
      customerStatus = 'BEING_PREPARED';
      return Future.value(reply(409, failure('ORDER_STATE_CONFLICT')));
    });
    await press(tester, confirm);

    expect(confirm, findsNothing);
    expect(find.text(ar.cancelAccepted), findsOneWidget);
    expect(find.text(ar.orderStatus('BEING_PREPARED')), findsOneWidget);
    expect(button, findsNothing);
    expect(find.byKey(const Key('order-support')), findsOneWidget);
  });

  testWidgets('a lost answer: trying again sends the same key and body', (
    tester,
  ) async {
    await open(tester);
    await press(tester, button);
    // The server cancels and the answer never arrives.
    answers.add((o) async {
      cancelled();
      throw DioException(
        requestOptions: o,
        type: DioExceptionType.connectionError,
      );
    });
    await press(tester, confirm);
    expect(find.text(ar.errOffline), findsOneWidget);

    // Closing the sheet and opening it again keeps the key.
    await press(tester, find.byKey(const Key('cancel-keep')));
    await press(tester, button);
    await press(tester, confirm);

    expect(sent, hasLength(2));
    expect(
      sent[1].headers['Idempotency-Key'],
      sent[0].headers['Idempotency-Key'],
    );
    expect(sent[1].data, sent[0].data);
    expect(find.text(ar.orderStatus('CANCELLED')), findsOneWidget);
  });

  testWidgets('a second tap while the first is on its way sends nothing', (
    tester,
  ) async {
    await open(tester);
    await press(tester, button);
    final answer = Completer<ResponseBody>();
    answers.add((_) => answer.future);

    await tester.tap(confirm);
    await tester.tap(confirm, warnIfMissed: false);
    await settle(tester);
    await tester.tap(confirm, warnIfMissed: false);
    await settle(tester);
    expect(sent, hasLength(1));

    cancelled();
    answer.complete(reply(200, ok(transition)));
    await settle(tester);
    expect(confirm, findsNothing);
  });
}
