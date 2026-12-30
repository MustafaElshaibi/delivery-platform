import 'dart:convert';

import 'package:dp_courier/core/routing/gate.dart';
import 'package:dp_courier/core/routing/router.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/courier_api.dart';

/// T-PAYMENT-009: the courier sees the reported items, never an amount, and answers once.
void main() {
  Map<String, Object?> claim({Map<String, Object?>? answer}) => {
    'id': 'claim-1',
    'orderId': 'order-1',
    'orderNumber': '48213907',
    'kind': 'MISSING',
    'status': 'OPEN',
    'wholeOrder': false,
    'createdAt': '2026-12-30T10:00:00.000Z',
    'answersDueAt': '2026-12-31T10:00:00.000Z',
    'storeName': 'Zurbian House',
    'storeNameAr': null,
    'items': [
      {
        'orderItemId': 'line-1',
        'name': 'Zurbian',
        'nameAr': null,
        'variantName': null,
        'quantity': 1,
      },
    ],
    'answer': answer,
  };

  testWidgets('answers a report about a delivery', (tester) async {
    final sent = <Object?>[];
    Map<String, Object?>? answer;
    final (backend, _, _) = await launch(tester, locale: const Locale('en'));
    backend.overrides['/api/v1/courier/claims'] = (_) => Future.value(
      reply(200, {
        ...ok([claim(answer: answer)]),
        'meta': {'requestId': 'r-1', 'nextCursor': null},
      }),
    );
    backend.overrides['/api/v1/courier/claims/claim-1/answer'] = (o) {
      sent.add(jsonDecode(o.data as String));
      answer = {
        'response': 'DISAGREE',
        'note': null,
        'createdAt': '2026-12-30T10:10:00.000Z',
      };
      return Future.value(reply(200, ok(claim(answer: answer))));
    };
    final container = ProviderScope.containerOf(
      tester.element(find.byType(Scaffold).first),
    );
    container.read(routerProvider).go(Routes.claims);
    await settle(tester);
    expect(find.text('1 × Zurbian'), findsOneWidget);
    await tapKey(tester, 'claim-disagree-claim-1');
    expect(sent, [
      {'response': 'DISAGREE'},
    ]);
    expect(find.text('You answered: I disagree'), findsOneWidget);
  });
}
