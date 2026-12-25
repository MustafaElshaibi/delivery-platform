import 'dart:async';

import 'package:dio/dio.dart';
import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_courier/core/l10n/app_strings.dart';
import 'package:dp_courier/features/earnings/statements/statement_logic.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/courier_api.dart';

/// T-SETTLEMENT-004: the courier's read-only earnings statements.
const _s1 = '5a5a5a5a-0000-4000-8000-000000000001';
const _s2 = '5a5a5a5a-0000-4000-8000-000000000002';
const _list = '/api/v1/courier/earnings/statements';

Map<String, Object?> _statement(
  String id, {
  String status = 'PARTIALLY_PAID',
  Object exponent = 2,
  String currency = 'YER',
  String net = '150000',
  String payable = '150000',
  String paid = '60000',
  int lineCount = 3,
  String? periodStart = '2026-11-01T00:00:00.000Z',
}) => {
  'id': id,
  'stream': 'COURIER_EARNINGS',
  'marketId': 'aaaaaaaa-0000-4000-8000-000000000001',
  'currency': currency,
  'exponent': exponent,
  'periodStart': periodStart,
  'periodEnd': '2026-11-30T00:00:00.000Z',
  'payableFrom': null,
  'status': status,
  'broughtForwardMinor': '0',
  'periodNetMinor': net,
  'netMinor': net,
  'payableMinor': payable,
  'receivableMinor': '0',
  'paidMinor': paid,
  'collectedMinor': '0',
  'lineCount': lineCount,
  'approvedAt': '2026-12-01T00:00:00.000Z',
  'createdAt': '2026-12-01T00:00:00.000Z',
};

Map<String, Object?> _line(int no, {String effect = '50000'}) => {
  'lineNo': no,
  'lineType': 'ENTRY',
  'ledgerEntryId': null,
  'ledgerTransactionId': null,
  'occurredAt': '2026-11-10T10:00:00.000Z',
  'postedBeforePeriod': false,
  'kind': 'courier.payout_accrued',
  'sourceType': null,
  'sourceId': null,
  'orderId': 'bbbbbbbb-0000-4000-8000-000000000009',
  'orderNumber': '48213907',
  'accountCode': '2100',
  'side': 'CREDIT',
  'amountMinor': effect,
  'effectMinor': effect,
  'carriedFromStatementId': null,
};

Map<String, Object?> _payout(String id, String status, String amount) => {
  'id': id,
  'status': status,
  'method': 'BANK_TRANSFER',
  'amountMinor': amount,
  'totalAmountMinor': amount,
  'maskedDestination': '****1234',
  'sentAt': '2026-12-02T08:00:00.000Z',
  'outcomeAt': null,
};

void main() {
  final t = ar.statements;

  group('money and wording', () {
    String money(String m, num e) =>
        statementMoney(m, exponent: e, currency: 'XXX', rawLabel: 'raw');

    test('exact digits from the statement exponent', () {
      expect(money('0', 0), contains('0 XXX'));
      expect(money('1500', 0), contains('1,500 XXX'));
      expect(money('150050', 2), contains('1,500.50 XXX'));
      expect(money('5', 2), contains('0.05 XXX'));
      expect(money('1234567', 3), contains('1,234.567 XXX'));
      expect(money('-250', 3), contains('-0.250 XXX'));
      // Beyond double precision: string maths only.
      expect(
        money('9007199254740993123', 2),
        contains('90,071,992,547,409,931.23 XXX'),
      );
    });

    test('no known exponent shows raw minor units, labelled', () {
      for (final e in [-1, 19, 2.5]) {
        final text = money('150050', e);
        expect(text, contains('150050 XXX (raw)'));
        expect(text, isNot(contains('.')));
      }
      expect(money('not-a-number', 2), '—');
    });

    test('position and still due', () {
      expect(positionOf('150').kind, StatementPosition.platformOwes);
      expect(positionOf('-150').kind, StatementPosition.courierOwes);
      expect(positionOf('-150').absolute, '150');
      expect(positionOf('0').kind, StatementPosition.even);
      expect(stillPayableMinor('150000', '60000'), '90000');
      expect(stillPayableMinor('100', '100'), '0');
      expect(stillPayableMinor('100', '300'), '0');
    });

    test('line kinds have texts, never a raw code', () {
      const kinds = [
        'courier.payout_accrued',
        'courier.addition_accrued',
        'compensation.accrued',
        'cash.delivery_collected',
        'cash.handover_received',
        'cash.remittance_shortage',
        'cash.discrepancy_resolved',
        'online.order_completed',
        'payout.settled',
        'payout.fee',
        'settlement.normalised',
        'settlement.collection_received',
        'COURIER_GOODWILL_CREDIT',
        'COURIER_PAY_REDUCTION',
        'COURIER_RECEIVABLE_RECOVERY',
      ];
      for (final l in [ar.statements, en.statements]) {
        for (final k in kinds) {
          expect(l.lineKind(k, '100'), isNot(contains(k)));
          expect(l.lineKind(k, '100'), isNot(contains('.')));
        }
        // Unknown kinds read neutrally by sign.
        expect(
          l.lineKind('something.new', '100'),
          isNot(contains('something')),
        );
        expect(l.lineKind(null, '-100'), isNot(l.lineKind(null, '100')));
      }
      expect(en.statements.lineKind('x', '5'), 'Earning');
      expect(en.statements.lineKind('x', '-5'), 'Adjustment');
      expect(en.statements.lineKind('x', '0'), 'Entry');
      expect(
        en.statements.lineKind('courier.payout_accrued', '5'),
        'Delivery pay',
      );
    });

    test('the period reads with a word, not an arrow', () {
      expect(
        ar.statements.period('1 نوفمبر', '30 نوفمبر'),
        'من 1 نوفمبر إلى 30 نوفمبر',
      );
      expect(en.statements.period('Nov 1', 'Nov 30'), 'Nov 1 to Nov 30');
      expect(en.statements.period(null, 'Nov 30'), contains('First statement'));
    });

    test('UNKNOWN reads as being confirmed, never failed', () {
      PartyPayoutDtoStatus s(String v) => PartyPayoutDtoStatus.fromJson(v);
      expect(payoutWordingOf(s('UNKNOWN')), PayoutWording.beingConfirmed);
      expect(payoutWordingOf(s('SUCCEEDED')), PayoutWording.paid);
      expect(payoutWordingOf(s('FAILED')), PayoutWording.failed);
      expect(payoutWordingOf(s('RETURNED')), PayoutWording.returned);
      expect(payoutWordingOf(s('PROCESSING')), PayoutWording.inProgress);
      expect(payoutWordingOf(s('SOMETHING_NEW')), PayoutWording.inProgress);
      for (final l in [ar.statements, en.statements]) {
        expect(
          l.payout(PayoutWording.beingConfirmed),
          isNot(l.payout(PayoutWording.failed)),
        );
      }
      expect(
        en.statements.payout(PayoutWording.beingConfirmed),
        'Being confirmed',
      );
      expect(ar.statements.status('PAYOUT_UNKNOWN'), 'الدفعة قيد التأكيد');
      expect(en.statements.status('PAYOUT_UNKNOWN'), 'Payment being confirmed');
      expect(en.statements.status('FROM_A_NEWER_SERVER'), 'Being processed');
    });
  });

  Future<CourierApi> openList(
    WidgetTester tester, {
    required void Function(CourierApi api) before,
    Locale locale = const Locale('ar'),
  }) async {
    final (_, api, _) = await launch(
      tester,
      locale: locale,
      before: (api) {
        api.availability = 'AVAILABLE';
        before(api);
      },
    );
    await tapKey(tester, 'open-earnings');
    await tapKey(tester, 'open-statements');
    return api;
  }

  testWidgets(
    'lists statements with period, status, totals and pages by cursor',
    (tester) async {
      final cursors = <String?>[];
      await openList(
        tester,
        before: (api) => api.backend.overrides[_list] = (r) {
          final cursor = r.queryParameters['cursor'] as String?;
          cursors.add(cursor);
          return reply(
            200,
            ok(
              cursor == null
                  ? {
                      'items': [
                        _statement(_s1),
                        _statement(
                          _s2,
                          status: 'PAYOUT_UNKNOWN',
                          exponent: 3,
                          currency: 'KWD',
                          net: '1234567',
                          payable: '1234567',
                          paid: '0',
                          periodStart: null,
                        ),
                      ],
                      'nextCursor': 'cursor-2',
                    }
                  : {
                      'items': [
                        _statement('5a5a5a5a-0000-4000-8000-000000000003'),
                      ],
                      'nextCursor': null,
                    },
            ),
          );
        },
      );

      expect(find.text(t.title), findsOneWidget);
      expect(find.byKey(const Key('statement-$_s1')), findsOneWidget);
      expect(find.text(t.status('PARTIALLY_PAID')), findsWidgets);
      expect(find.text(t.status('PAYOUT_UNKNOWN')), findsOneWidget);
      expect(
        tester.widget<Text>(find.byKey(const Key('statement-net-$_s1'))).data,
        allOf(contains(t.platformOwes), contains('1,500.00 YER')),
      );
      expect(
        tester.widget<Text>(find.byKey(const Key('statement-still-$_s1'))).data,
        contains('900.00 YER'),
      );
      // The statement's own exponent (3) and currency; a first statement has no start.
      expect(
        tester.widget<Text>(find.byKey(const Key('statement-net-$_s2'))).data,
        contains('1,234.567 KWD'),
      );
      expect(find.textContaining(t.firstStatement), findsOneWidget);
      expect(find.byKey(const Key('statements-more')), findsOneWidget);

      await tapKey(tester, 'statements-more');
      expect(cursors, [null, 'cursor-2']);
      expect(
        find.byKey(const Key('statement-5a5a5a5a-0000-4000-8000-000000000003')),
        findsOneWidget,
      );
      expect(find.byKey(const Key('statements-more')), findsNothing);
    },
  );

  testWidgets('right to left in Arabic, left to right in English', (
    tester,
  ) async {
    await openList(
      tester,
      before: (api) => api.backend.overrides[_list] = (_) => reply(
        200,
        ok({
          'items': [_statement(_s1)],
          'nextCursor': null,
        }),
      ),
    );
    expect(
      Directionality.of(tester.element(find.text(t.title))),
      TextDirection.rtl,
    );
  });

  testWidgets('English texts', (tester) async {
    await openList(
      tester,
      locale: const Locale('en'),
      before: (api) => api.backend.overrides[_list] = (_) => reply(
        200,
        ok({
          'items': [_statement(_s1)],
          'nextCursor': null,
        }),
      ),
    );
    expect(find.text(en.statements.title), findsOneWidget);
    expect(find.text('Partly paid'), findsOneWidget);
    expect(
      Directionality.of(tester.element(find.text(en.statements.title))),
      TextDirection.ltr,
    );
  });

  testWidgets('no statements: an empty state, not an error', (tester) async {
    await openList(
      tester,
      before: (api) =>
          api.backend.overrides[_list] = (_) =>
              reply(200, ok({'items': <Object>[], 'nextCursor': null})),
    );
    expect(find.byKey(const Key('statements-empty')), findsOneWidget);
    expect(find.text(t.none), findsOneWidget);
  });

  testWidgets('a failed load shows a translated message and retries', (
    tester,
  ) async {
    var fail = true;
    await openList(
      tester,
      before: (api) => api.backend.overrides[_list] = (_) => fail
          ? reply(500, failure('SOMETHING_ELSE_BROKE'))
          : reply(
              200,
              ok({
                'items': [_statement(_s1)],
                'nextCursor': null,
              }),
            ),
    );
    expect(find.text(ar.retry), findsOneWidget);
    expect(find.textContaining('SOMETHING_ELSE_BROKE'), findsNothing);
    fail = false;
    await tapText(tester, ar.retry);
    expect(find.byKey(const Key('statement-$_s1')), findsOneWidget);
  });

  testWidgets('a refresh while the next page is pending drops the late page', (
    tester,
  ) async {
    final late = Completer<ResponseBody>();
    var calls = 0;
    await openList(
      tester,
      before: (api) => api.backend.overrides[_list] = (r) {
        calls++;
        if (r.queryParameters['cursor'] != null) return late.future;
        return reply(
          200,
          ok({
            'items': [_statement(_s1)],
            'nextCursor': 'cursor-2',
          }),
        );
      },
    );
    await tapKey(tester, 'statements-more');
    expect(calls, 2);
    // Pull to refresh: the first page again, then the stale second page answers.
    await tester.fling(find.byType(ListView), const Offset(0, 400), 1000);
    await settle(tester);
    expect(calls, 3);
    late.complete(
      reply(
        200,
        ok({
          'items': [_statement(_s2)],
          'nextCursor': null,
        }),
      ),
    );
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 20)),
    );
    await settle(tester);
    expect(find.byKey(const Key('statement-$_s1')), findsOneWidget);
    expect(find.byKey(const Key('statement-$_s2')), findsNothing);
    // The refreshed list can page again.
    expect(find.byKey(const Key('statements-more')), findsOneWidget);
  });

  testWidgets('a carried-forward statement shows no amount still due', (
    tester,
  ) async {
    await openList(
      tester,
      before: (api) => api.backend.overrides[_list] = (_) => reply(
        200,
        ok({
          'items': [_statement(_s1, status: 'CARRIED_FORWARD')],
          'nextCursor': null,
        }),
      ),
    );
    expect(find.byKey(const Key('statement-still-$_s1')), findsNothing);
    expect(find.byKey(const Key('statement-carried-$_s1')), findsOneWidget);
    expect(find.text(t.carriedNote), findsWidgets);
  });

  group('detail', () {
    const detail = '$_list/$_s1';

    Future<List<Object?>> openDetail(
      WidgetTester tester, {
      List<Map<String, Object?>>? payouts,
      Map<String, Object?>? statement,
    }) async {
      final afterLines = <Object?>[];
      // Tall enough that the whole list is built (a ListView builds only what is near).
      tester.view.physicalSize = const Size(800, 3000);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await openList(
        tester,
        before: (api) {
          api.backend.overrides[_list] = (_) => reply(
            200,
            ok({
              'items': [statement ?? _statement(_s1)],
              'nextCursor': null,
            }),
          );
          api.backend.overrides[detail] = (r) {
            final after = r.queryParameters['afterLine'];
            afterLines.add(after);
            return reply(
              200,
              ok({
                'statement': statement ?? _statement(_s1),
                'lines': after == null
                    ? [_line(1), _line(2)]
                    : [_line(3, effect: '50000')],
                'nextAfterLine': after == null ? 2 : null,
                'payouts':
                    payouts ??
                    [
                      _payout(
                        'c0c0c0c0-0000-4000-8000-000000000001',
                        'SUCCEEDED',
                        '60000',
                      ),
                      _payout(
                        'c0c0c0c0-0000-4000-8000-000000000002',
                        'UNKNOWN',
                        '30000',
                      ),
                    ],
              }),
            );
          };
        },
      );
      await tapKey(tester, 'statement-$_s1');
      return afterLines;
    }

    testWidgets(
      'shows amounts, partial payouts, still due and masked destination',
      (tester) async {
        await openDetail(tester);
        expect(
          tester.widget<Text>(find.byKey(const Key('statement-position'))).data,
          allOf(contains(t.platformOwes), contains('1,500.00 YER')),
        );
        expect(
          tester.widget<Text>(find.byKey(const Key('statement-paid'))).data,
          contains('600.00 YER'),
        );
        expect(
          tester.widget<Text>(find.byKey(const Key('statement-still'))).data,
          contains('900.00 YER'),
        );
        expect(find.text(t.payout(PayoutWording.paid)), findsOneWidget);
        expect(
          find.text(t.payout(PayoutWording.beingConfirmed)),
          findsOneWidget,
        );
        expect(find.text(t.payout(PayoutWording.failed)), findsNothing);
        expect(find.textContaining('****1234'), findsNWidgets(2));
        expect(find.text(t.noPayouts), findsNothing);
      },
    );

    testWidgets('pages lines with the API cursor and counts them', (
      tester,
    ) async {
      final afterLines = await openDetail(tester);
      expect(find.text(t.showing(2, 3)), findsOneWidget);
      expect(find.byKey(const Key('line-1')), findsOneWidget);
      expect(find.byKey(const Key('line-3')), findsNothing);

      await tapKey(tester, 'lines-more');
      expect(afterLines, [null, 2]);
      expect(find.byKey(const Key('line-3')), findsOneWidget);
      expect(find.text(t.showing(3, 3)), findsOneWidget);
      expect(find.byKey(const Key('lines-more')), findsNothing);
    });

    testWidgets(
      'a carried-forward detail shows no still-due row; lines have titles',
      (tester) async {
        await openDetail(
          tester,
          statement: _statement(_s1, status: 'CARRIED_FORWARD'),
        );
        expect(find.byKey(const Key('statement-still')), findsNothing);
        expect(find.byKey(const Key('statement-carried')), findsOneWidget);
        expect(
          find.text(t.lineKind('courier.payout_accrued', '1')),
          findsWidgets,
        );
        expect(find.textContaining('courier.'), findsNothing);
      },
    );

    testWidgets('no payouts yet', (tester) async {
      await openDetail(tester, payouts: []);
      expect(find.byKey(const Key('statement-no-payouts')), findsOneWidget);
    });

    testWidgets('no known currency digits: raw minor units, never guessed', (
      tester,
    ) async {
      await openDetail(tester, statement: _statement(_s1, exponent: -1));
      final text = tester
          .widget<Text>(find.byKey(const Key('statement-paid')))
          .data!;
      expect(text, contains('60000 YER (${t.rawMinor})'));
      expect(text, isNot(contains('600.00')));
    });

    testWidgets('a statement that is gone shows a translated message', (
      tester,
    ) async {
      final (_, api, _) = await launch(
        tester,
        before: (api) {
          api.availability = 'AVAILABLE';
          api.backend.overrides[_list] = (_) => reply(
            200,
            ok({
              'items': [_statement(_s1)],
              'nextCursor': null,
            }),
          );
          api.backend.overrides['$_list/$_s1'] = (_) =>
              reply(404, failure('SETTLEMENT_STATEMENT_NOT_FOUND'));
        },
      );
      expect(api, isNotNull);
      await tapKey(tester, 'open-earnings');
      await tapKey(tester, 'open-statements');
      await tapKey(tester, 'statement-$_s1');
      expect(find.text(t.notFound), findsOneWidget);
      expect(
        find.textContaining('SETTLEMENT_STATEMENT_NOT_FOUND'),
        findsNothing,
      );
    });
  });
}
