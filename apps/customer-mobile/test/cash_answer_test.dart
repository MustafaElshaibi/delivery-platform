import 'package:dio/dio.dart';
import 'package:dp_customer/core/routing/gate.dart';
import 'package:dp_customer/core/routing/router.dart';
import 'package:dp_customer/features/checkout/pays_with.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/harness.dart';
import 'support/shop_api.dart';

/// T-PAY-CASH-005: what the customer will pay with, and what they say about the recorded cash.
/// Every amount comes from the scripted server.
void main() {
  const orderId = 'order-1';
  const path = '/api/v1/orders/$orderId';
  final card = find.byKey(const Key('cash-answer-card'));
  final correct = find.byKey(const Key('cash-answer-correct'));
  final tip = find.byKey(const Key('cash-answer-tip'));
  final notTip = find.byKey(const Key('cash-answer-not-tip'));
  final wrong = find.byKey(const Key('cash-answer-wrong'));

  Map<String, Object?> check({
    String recorded = '260000',
    String difference = '0',
    String? answer,
    String? customerAmount,
    String? tipAmount,
    bool canAnswer = true,
    bool refunded = false,
  }) => {
    'dueMinor': '260000',
    'recordedMinor': recorded,
    'differenceMinor': difference,
    'answer': answer,
    'customerAmountMinor': customerAmount,
    'tipAmountMinor': tipAmount,
    'answeredAt': answer == null ? null : '2026-11-27T11:00:00.000Z',
    'canAnswer': canAnswer && answer == null,
    'canTip': canAnswer && answer == null && difference != '0' && !refunded,
    'answerBy': '2026-11-30T11:00:00.000Z',
  };

  late Map<String, Object?>? cashCheck;
  late String? paysWith;
  var paysExact = false;
  late List<RequestOptions> sentAnswers;
  late List<Future<ResponseBody> Function(RequestOptions)> answers;

  Map<String, Object?> delivered() => {
    ...ShopApi.order(orderId),
    'status': 'COMPLETED',
    'customerStatus': 'DELIVERED',
    'cashCheck': cashCheck,
    'customerPaysWithMinor': paysWith,
    'customerPaysExact': paysExact,
  };

  Future<void> open(
    WidgetTester tester, {
    Locale locale = const Locale('en'),
  }) async {
    final backend = FakeBackend(refreshDelay: Duration.zero);
    ShopApi(backend);
    sentAnswers = [];
    answers = [];
    backend.overrides[path] = (_) => reply(200, ok(delivered()));
    backend.overrides['$path/cash-answer'] = (o) {
      sentAnswers.add(o);
      if (answers.isNotEmpty) return answers.removeAt(0)(o);
      final sentBody = body(o);
      final answer = sentBody['answer']! as String;
      cashCheck = {
        ...cashCheck!,
        'answer': answer,
        'customerAmountMinor': sentBody['customerAmountMinor'],
        'tipAmountMinor': answer == 'TIP'
            ? cashCheck!['differenceMinor']
            : null,
        'answeredAt': '2026-11-27T11:00:00.000Z',
        'canAnswer': false,
      };
      return Future.value(reply(200, ok(delivered())));
    };
    await launch(
      tester,
      backend: backend,
      locale: locale,
      store: signedInStore(),
    );
    final app = tester.element(find.byType(Scaffold).first);
    ProviderScope.containerOf(app)
        .read(routerProvider)
        .go(Routes.order(orderId));
    await settle(tester);
  }

  Future<void> press(WidgetTester tester, Finder finder) async {
    await tester.ensureVisible(finder);
    await settle(tester);
    await tester.tap(finder);
    await settle(tester);
  }

  setUp(() {
    cashCheck = null;
    paysWith = null;
    paysExact = false;
  });

  testWidgets(
    'asks whether the recorded amount is right and shows the answer',
    (tester) async {
      cashCheck = check();
      await open(tester);
      expect(card, findsOneWidget);
      expect(find.textContaining('2,600.00 YER'), findsWidgets);
      expect(tip, findsNothing);
      expect(notTip, findsNothing);
      await press(tester, correct);
      expect(body(sentAnswers.single), {
        'answer': 'CORRECT',
        'recordedMinor': '260000',
      });
      expect(sentAnswers.single.headers['Idempotency-Key'], isNotNull);
      expect(find.text(en.cashSaved), findsOneWidget);
      expect(find.byKey(const Key('cash-answer-said')), findsOneWidget);
      expect(correct, findsNothing);
    },
  );

  testWidgets('more than the total: only the customer can call it a tip', (
    tester,
  ) async {
    cashCheck = check(recorded: '310000', difference: '50000');
    await open(tester, locale: const Locale('ar'));
    expect(
      find.descendant(of: card, matching: find.textContaining('500.00 YER')),
      findsOneWidget,
      reason: 'the extra, from the server',
    );
    expect(correct, findsNothing);
    expect(notTip, findsOneWidget);
    expect(wrong, findsOneWidget);
    await press(tester, tip);
    expect(body(sentAnswers.single)['answer'], 'TIP');
    expect(find.text(ar.cashSaved), findsOneWidget);
  });

  testWidgets('not a tip: Wassel will check it, with no date promised', (
    tester,
  ) async {
    cashCheck = check(recorded: '310000', difference: '50000');
    await open(tester);
    await press(tester, notTip);
    expect(body(sentAnswers.single)['answer'], 'NOT_TIP');
    expect(find.textContaining('Wassel will check it'), findsOneWidget);
  });

  testWidgets('another amount is typed, must differ, and a lost answer keeps '
      'its key', (tester) async {
    cashCheck = check();
    await open(tester);
    await press(tester, wrong);
    final field = find.byKey(const Key('cash-answer-amount'));
    final send = find.byKey(const Key('cash-answer-send'));
    await tester.enterText(field, '2600');
    await press(tester, send);
    expect(sentAnswers, isEmpty, reason: 'the same as the recorded amount');
    answers.add(
      (o) async => throw DioException(
        requestOptions: o,
        type: DioExceptionType.connectionError,
      ),
    );
    await tester.enterText(field, '٣٠٠٠');
    await press(tester, send);
    expect(find.text(en.errOffline), findsOneWidget);
    await press(tester, send);
    expect(body(sentAnswers.last), {
      'answer': 'WRONG',
      'recordedMinor': '260000',
      'customerAmountMinor': '300000',
    });
    expect(
      sentAnswers.last.headers['Idempotency-Key'],
      sentAnswers.first.headers['Idempotency-Key'],
    );
    expect(find.textContaining('3,000.00 YER'), findsOneWidget);
  });

  testWidgets('answered elsewhere: the order is read again', (tester) async {
    cashCheck = check();
    await open(tester);
    answers.add((_) async {
      cashCheck = check(answer: 'CORRECT');
      return reply(409, failure('CASH_ALREADY_ANSWERED'));
    });
    await press(tester, correct);
    expect(find.byKey(const Key('cash-answer-said')), findsOneWidget);
    expect(find.text(en.forCode('CASH_ALREADY_ANSWERED')!), findsOneWidget);
  });

  testWidgets(
    'no card before the cash was recorded, or after the time passed',
    (tester) async {
      paysWith = '1000000';
      await open(tester);
      expect(card, findsNothing);
      expect(find.byKey(const Key('order-pays-with')), findsOneWidget);
      expect(find.textContaining('10,000.00 YER'), findsOneWidget);
    },
  );

  testWidgets('"the exact amount" is shown in words, not as the old total', (
    tester,
  ) async {
    paysWith = '260000';
    paysExact = true;
    await open(tester);
    expect(find.text(en.paysExactLine), findsOneWidget);
    expect(find.textContaining(en.paysWithLine('')), findsNothing);
  });

  testWidgets('a refunded extra cannot be called a tip', (tester) async {
    cashCheck = check(recorded: '310000', difference: '50000', refunded: true);
    await open(tester);
    expect(tip, findsNothing);
    expect(notTip, findsOneWidget);
    expect(wrong, findsOneWidget);
  });

  testWidgets('a closed window shows nothing to answer', (tester) async {
    cashCheck = check(canAnswer: false);
    await open(tester);
    expect(card, findsNothing);
  });

  testWidgets('large text, small phone and dark theme: no overflow', (
    tester,
  ) async {
    tester.platformDispatcher.textScaleFactorTestValue = 2;
    tester.platformDispatcher.platformBrightnessTestValue = Brightness.dark;
    tester.view.physicalSize = const Size(320, 568);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.platformDispatcher.clearAllTestValues);
    addTearDown(tester.view.reset);
    cashCheck = check(recorded: '310000', difference: '50000');
    await open(tester, locale: const Locale('ar'));
    await tester.scrollUntilVisible(
      wrong,
      200,
      scrollable: find.byType(Scrollable).first,
    );
    await press(tester, wrong);
    await tester.ensureVisible(find.byKey(const Key('cash-answer-send')));
    await settle(tester);
    expect(tester.takeException(), isNull);
  });

  group('what the customer will pay with', () {
    test(
      'exact sends the total, typed must reach it, unknown sends nothing',
      () {
        ({String? minor, bool valid}) of(PaysWith c, [String typed = '']) =>
            paysWithMinor(c, typed, payableMinor: '260000', exponent: 2);
        expect(of(PaysWith.unknown), (minor: null, valid: true));
        expect(of(PaysWith.exact), (minor: '260000', valid: true));
        expect(of(PaysWith.other, '10,000'), (minor: '1000000', valid: true));
        expect(of(PaysWith.other, '2599'), (minor: null, valid: false));
        expect(of(PaysWith.other), (minor: null, valid: false));
        expect(
          paysWithMinor(
            PaysWith.other,
            '5000',
            payableMinor: '2600',
            exponent: 0,
          ),
          (minor: '5000', valid: true),
        );
      },
    );
  });

  testWidgets(
    'checkout: a typed amount below the total is stopped, then sent',
    (tester) async {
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
      await launch(
        tester,
        backend: backend,
        store: signedInStore(),
        locale: const Locale('en'),
      );
      await tapText(tester, en.viewCart(1));
      await tapKey(tester, 'checkout');
      // Large text on a small phone, from the checkout on.
      tester.platformDispatcher.textScaleFactorTestValue = 2;
      tester.view.physicalSize = const Size(320, 568);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.platformDispatcher.clearAllTestValues);
      addTearDown(tester.view.reset);
      await settle(tester);
      Future<void> reveal(String key) async {
        await tester.scrollUntilVisible(
          find.byKey(Key(key)),
          200,
          scrollable: find.byType(Scrollable).first,
        );
        await settle(tester);
      }

      await reveal('pays-with-other');
      await press(tester, find.byKey(const Key('pays-with-other')));
      await reveal('pays-with-amount');
      await tester.enterText(find.byKey(const Key('pays-with-amount')), '10');
      await press(tester, find.text(en.placeOrder));
      expect(sent(backend, '/api/v1/orders', method: 'POST'), isEmpty);
      expect(find.text(en.paysWithTooLow).hitTestable(), findsOneWidget);
      expect(tester.takeException(), isNull);
      await reveal('pays-with-amount');
      await tester.enterText(
        find.byKey(const Key('pays-with-amount')),
        '10000',
      );
      await press(tester, find.text(en.placeOrder));
      final placed = sent(backend, '/api/v1/orders', method: 'POST').single;
      expect(body(placed)['customerPaysWithMinor'], '1000000');
      expect(tester.takeException(), isNull);
    },
  );
}
