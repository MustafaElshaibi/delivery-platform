import 'dart:convert';

import 'package:dp_courier/features/cash/my_cash_screen.dart';
import 'package:dp_courier/core/routing/gate.dart';
import 'package:dp_courier/core/routing/router.dart';
import 'package:dp_courier/app.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/courier_api.dart';

/// T-SETTLEMENT-009: "My cash" and the courier's answer to a hand-in.
const _mine = '/api/v1/courier/cash';
const _list = '/api/v1/courier/cash/hand-ins';
const _h = '7a7a7a7a-0000-4000-8000-000000000001';
const _order = 'bbbbbbbb-0000-4000-8000-0000000abc12';
const _answerPath = '$_list/$_h/answer';

Map<String, Object?> _handIn({
  String amount = '150050',
  int exponent = 2,
  Map<String, Object?>? answer,
}) => {
  'id': _h,
  'receiptNumber': 'CR-000123',
  'amountMinor': amount,
  'currency': 'YER',
  'currencyExponent': exponent,
  'createdAt': '2026-12-20T09:00:00.000Z',
  'receivedByName': 'Huda',
  'answerRequested': true,
  'orders': [
    {
      'paymentId': 'cccccccc-0000-4000-8000-000000000001',
      'orderId': _order,
      'orderNumber': '48213907',
      'amountMinor': amount,
      'collectedMinor': amount,
      'deliveredAt': '2026-12-19T10:00:00.000Z',
    },
  ],
  'answer': answer,
  'reviewedAt': null,
};

/// Scripts the cash routes; returns the bodies and idempotency keys of the answers sent.
List<(Map<String, Object?>, Object?)> _script(
  CourierApi api, {
  String kind = 'PLATFORM',
  String held = '7000',
  bool shortage = false,
  int exponent = 2,
  String amount = '150050',
  int failures = 0,
}) {
  final sent = <(Map<String, Object?>, Object?)>[];
  Map<String, Object?>? answer;
  var toFail = failures;
  final o = api.backend.overrides;
  o[_mine] = (_) => reply(
    200,
    ok({
      'kind': kind,
      'employerName': kind == 'MERCHANT' ? 'Aden Demo Kitchen' : null,
      'currency': 'YER',
      'currencyExponent': exponent,
      'heldMinor': held,
      'openOrderCount': 1,
      'openOrders': [
        {
          'orderId': _order,
          'orderNumber': '48213907',
          'deliveredAt': '2026-12-21T10:00:00.000Z',
          'collectedMinor': '9000',
          'openMinor': '7000',
        },
      ],
      'openShortages': [
        if (shortage)
          {
            'id': 'dddddddd-0000-4000-8000-000000000001',
            'amountMinor': '500',
            'createdAt': '2026-12-20T10:00:00.000Z',
            'orders': <Object>[],
          },
      ],
      'awaitingAnswer': kind == 'PLATFORM' && answer == null
          ? [_handIn(amount: amount, exponent: exponent)]
          : <Object>[],
    }),
  );
  o[_list] = (_) => reply(200, {
    ...ok([_handIn(amount: amount, exponent: exponent, answer: answer)]),
    'meta': {
      'requestId': '6f1d2c3b-0000-4000-8000-000000000001',
      'nextCursor': null,
    },
  });
  o[_answerPath] = (r) {
    final body = jsonDecode(r.data as String) as Map<String, Object?>;
    sent.add((
      body,
      r.headers['idempotency-key'] ?? r.headers['Idempotency-Key'],
    ));
    if (toFail > 0) {
      toFail--;
      return reply(500, failure('INTERNAL'));
    }
    answer = {
      'answer': body['answer'],
      'claimedMinor': body['claimedMinor'],
      'note': body['note'],
      'answeredAt': '2026-12-22T10:00:00.000Z',
    };
    return reply(
      200,
      ok(_handIn(amount: amount, exponent: exponent, answer: answer)),
    );
  };
  return sent;
}

void main() {
  final t = ar.cash;

  testWidgets('reached from the work and earnings screens', (tester) async {
    await launch(tester, before: _script);
    await tapKey(tester, 'open-my-cash');
    expect(find.byType(MyCashScreen), findsOneWidget);
    await tester.binding.handlePopRoute();
    await settle(tester);
    await tapKey(tester, 'open-earnings');
    await tapKey(tester, 'open-my-cash');
    expect(find.byType(MyCashScreen), findsOneWidget);
  });

  testWidgets('shows what is held order by order and confirms a hand-in', (
    tester,
  ) async {
    late List<(Map<String, Object?>, Object?)> sent;
    await launch(tester, before: (api) => sent = _script(api, failures: 1));
    await tapKey(tester, 'open-my-cash');
    expect(find.text(t.waitingTitle), findsOneWidget);
    expect(find.textContaining('#48213907'), findsWidgets);
    expect(find.textContaining('CR-000123'), findsWidgets);
    expect(find.textContaining('1,500.50 YER'), findsWidgets);
    expect(find.textContaining('70.00 YER'), findsWidgets);

    await tapKey(tester, 'hand-in-confirm-$_h');
    expect(find.byKey(const Key('hand-in-problem')), findsOneWidget);
    await tapKey(tester, 'hand-in-confirm-$_h');
    expect(sent.map((e) => e.$1['answer']), ['CONFIRMED', 'CONFIRMED']);
    // The retry is the same request to the server.
    expect(sent[0].$2, isNotNull);
    expect(sent[1].$2, sent[0].$2);
    expect(find.text(t.waitingTitle), findsNothing);
    expect(find.textContaining(t.confirmed), findsOneWidget);
  });

  testWidgets('a dispute asks the amount and a note, then asks once more', (
    tester,
  ) async {
    late List<(Map<String, Object?>, Object?)> sent;
    await launch(
      tester,
      before: (api) => sent = _script(api, exponent: 0, amount: '1500'),
    );
    await tapKey(tester, 'open-my-cash');
    await tapKey(tester, 'hand-in-wrong-$_h');
    await tester.enterText(find.byKey(const Key('dispute-amount')), '1500');
    await tapKey(tester, 'dispute-continue');
    expect(find.text(t.sameAmount), findsOneWidget);
    expect(find.text(t.noteRequired), findsOneWidget);

    // Arabic-Indic digits; a currency without decimals refuses a fraction.
    await tester.enterText(find.byKey(const Key('dispute-amount')), '14.5');
    await tapKey(tester, 'dispute-continue');
    expect(find.text(t.badAmount), findsOneWidget);
    await tester.enterText(find.byKey(const Key('dispute-amount')), '١٤٠٠');
    await tester.enterText(find.byKey(const Key('dispute-note')), 'دفعت أقل');
    await tapKey(tester, 'dispute-continue');
    expect(sent, isEmpty);
    await tapKey(tester, 'dispute-sure');
    expect(sent.single.$1, {
      'answer': 'DISPUTED',
      'claimedMinor': '1400',
      'note': 'دفعت أقل',
    });
    expect(find.textContaining('1,400 YER'), findsOneWidget);
  });

  testWidgets('a merchant courier sees a plain sentence, no platform figures', (
    tester,
  ) async {
    await launch(
      tester,
      locale: const Locale('en'),
      before: (api) => _script(api, kind: 'MERCHANT', held: '0'),
    );
    await tapKey(tester, 'open-my-cash');
    expect(find.text(en.cash.merchant('Aden Demo Kitchen')), findsOneWidget);
    expect(find.byKey(const Key('cash-held')), findsNothing);
  });

  for (final (name, held, shortage) in [
    ('cash still held', '7000', false),
    ('an open shortage', '0', true),
  ]) {
    testWidgets('a merchant courier with $name also sees the platform part', (
      tester,
    ) async {
      await launch(
        tester,
        locale: const Locale('en'),
        before: (api) =>
            _script(api, kind: 'MERCHANT', held: held, shortage: shortage),
      );
      await tapKey(tester, 'open-my-cash');
      expect(find.byKey(const Key('cash-merchant')), findsOneWidget);
      expect(find.byKey(const Key('cash-held')), findsOneWidget);
      expect(
        find.textContaining(en.cash.shortage),
        shortage ? findsOneWidget : findsNothing,
      );
    });
  }

  testWidgets('the notification opens My cash', (tester) async {
    await launch(
      tester,
      before: (api) {
        _script(api);
        api.notifications.add({
          'id': '9a9a9a9a-0000-4000-8000-000000000001',
          'type': 'CASH_HAND_IN_TO_CONFIRM',
          'data': {'handoverId': _h},
          'readAt': null,
          'createdAt': '2026-12-22T10:00:00.000Z',
        });
      },
    );
    ProviderScope.containerOf(tester.element(find.byType(CourierApp)))
        .read(routerProvider)
        .go(Routes.notifications);
    await settle(tester);
    await tester.tap(find.text(t.waitingTitle));
    await settle(tester);
    expect(find.byType(MyCashScreen), findsOneWidget);
  });

  // An overflow fails the test by itself.
  for (final (locale, brightness) in [
    (const Locale('ar'), Brightness.light),
    (const Locale('en'), Brightness.dark),
  ]) {
    testWidgets('fits a 320 px phone at 200% text: $locale', (tester) async {
      tester.view
        ..devicePixelRatio = 1
        ..physicalSize = const Size(320, 568);
      tester.platformDispatcher
        ..platformBrightnessTestValue = brightness
        ..textScaleFactorTestValue = 2;
      addTearDown(tester.view.reset);
      addTearDown(tester.platformDispatcher.clearAllTestValues);
      await launch(tester, locale: locale, before: _script);
      ProviderScope.containerOf(tester.element(find.byType(CourierApp)))
          .read(routerProvider)
          .go(Routes.cash);
      await settle(tester);
      expect(tester.takeException(), isNull);
      await tapKey(tester, 'hand-in-wrong-$_h');
      await tapKey(tester, 'dispute-continue');
      expect(tester.takeException(), isNull, reason: 'dispute sheet');
      await tester.enterText(find.byKey(const Key('dispute-amount')), '1');
      await tester.enterText(find.byKey(const Key('dispute-note')), 'abc');
      await tapKey(tester, 'dispute-continue');
      expect(tester.takeException(), isNull, reason: 'confirmation');
    });
  }
}
