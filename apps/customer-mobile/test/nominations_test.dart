import 'package:dp_customer/features/home/home_screen.dart';
import 'package:dp_customer/features/nominations/nomination_strings.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/harness.dart';
import 'support/shop_api.dart';

/// T-DELIVERY-011: a nominated person answers from the customer app.
void main() {
  final arN = NominationStrings.forLocale(const Locale('ar'));
  final enN = NominationStrings.forLocale(const Locale('en'));

  Map<String, Object?> nomination({List<String> branches = const []}) => {
    'id': 'n1',
    'merchantId': 'aaaaaaaa-0000-4000-8000-000000000001',
    'merchantName': 'Crater Grill',
    'allBranches': branches.isEmpty,
    'branches': [
      for (final b in branches) {'id': 'b-$b', 'name': b},
    ],
    'vehicleType': 'MOTORCYCLE',
    'expiresAt': '2026-12-01T09:00:00.000Z',
    'createdAt': '2026-11-24T09:00:00.000Z',
  };

  /// A signed-in customer on home; [pending] is what the server holds for their phone.
  Future<(FakeBackend, _Nominations)> open(
    WidgetTester tester, {
    List<Map<String, Object?>> pending = const [],
    Locale locale = const Locale('ar'),
    bool verified = true,
    void Function(_Nominations api)? before,
  }) async {
    final backend = FakeBackend(refreshDelay: Duration.zero);
    ShopApi(backend, verified: verified);
    final api = _Nominations(backend)..pending.addAll(pending);
    before?.call(api);
    await launch(
      tester,
      backend: backend,
      store: signedInStore(),
      locale: locale,
    );
    return (backend, api);
  }

  testWidgets(
    'Arabic, right to left: accept, then sign in to the courier app',
    (tester) async {
      final (_, api) = await open(tester, pending: [nomination()]);
      expect(find.text(arN.entry), findsOneWidget);

      await tapKey(tester, 'open-nominations');

      expect(
        Directionality.of(tester.element(find.text(arN.intro))),
        TextDirection.rtl,
      );
      expect(find.text('Crater Grill'), findsOneWidget);
      expect(find.text(arN.allBranches), findsOneWidget);
      expect(
        find.text(arN.vehicle(arN.vehicleName('MOTORCYCLE'))),
        findsOneWidget,
      );

      await tapKey(tester, 'accept-n1');

      expect(api.answers, ['accept']);
      expect(find.text(arN.accepted('Crater Grill')), findsOneWidget);
      expect(find.text(arN.none), findsOneWidget);

      await tester.tap(find.byType(BackButton));
      await settle(tester);
      expect(find.byKey(const Key('open-nominations')), findsNothing);
    },
  );

  testWidgets('English, left to right: declining asks first', (tester) async {
    final (_, api) = await open(
      tester,
      locale: const Locale('en'),
      pending: [
        nomination(branches: ['Crater', 'Mansoura']),
      ],
    );
    await tapKey(tester, 'open-nominations');

    expect(
      Directionality.of(tester.element(find.text(enN.intro))),
      TextDirection.ltr,
    );
    expect(find.text('Branches: Crater · Mansoura'), findsOneWidget);

    await tapKey(tester, 'decline-n1');
    await tapText(tester, enN.keep);
    expect(api.answers, isEmpty);

    await tapKey(tester, 'decline-n1');
    await tapKey(tester, 'confirm-decline');

    expect(api.answers, ['decline']);
    expect(find.text(enN.declined), findsOneWidget);
    expect(find.text(enN.none), findsOneWidget);
  });

  testWidgets('without a nomination there is no entry', (tester) async {
    await open(tester);

    expect(find.byKey(const Key('open-nominations')), findsNothing);
    expect(find.byType(StoreCard), findsOneWidget);
  });

  testWidgets('a failed request shows nothing and blocks nothing', (
    tester,
  ) async {
    await open(
      tester,
      pending: [nomination()],
      before: (api) => api.listRefusal = 'INTERNAL_ERROR',
    );

    expect(find.byKey(const Key('open-nominations')), findsNothing);
    expect(find.byType(StoreCard), findsOneWidget);
  });

  testWidgets('an unverified phone asks for nothing', (tester) async {
    final (backend, _) = await open(
      tester,
      pending: [nomination()],
      verified: false,
    );

    expect(find.byKey(const Key('open-nominations')), findsNothing);
    expect(sent(backend, '/api/v1/courier/nominations'), isEmpty);
  });

  testWidgets('a refused answer is explained and the list stays', (
    tester,
  ) async {
    await open(
      tester,
      locale: const Locale('en'),
      pending: [nomination()],
      before: (api) => api.answerRefusal = 'COURIER_APPLICATION_EXISTS',
    );
    await tapKey(tester, 'open-nominations');

    await tapKey(tester, 'accept-n1');

    expect(
      find.text(enN.forCode('COURIER_APPLICATION_EXISTS')!),
      findsOneWidget,
    );
    expect(find.byKey(const Key('nomination-n1')), findsOneWidget);
    expect(find.byKey(const Key('nomination-notice')), findsNothing);
  });

  testWidgets('a list that fails to reload offers a retry', (tester) async {
    final (_, api) = await open(
      tester,
      locale: const Locale('en'),
      pending: [nomination()],
    );
    await tapKey(tester, 'open-nominations');

    api
      ..answerRefusal = 'NOMINATION_STATE_CONFLICT'
      ..listRefusal = 'INTERNAL_ERROR';
    await tapKey(tester, 'accept-n1');
    expect(find.text(en.retry), findsOneWidget);

    api.listRefusal = null;
    await tapText(tester, en.retry);

    expect(find.byKey(const Key('nomination-n1')), findsOneWidget);
  });
}

/// The nomination routes on the shop's fake backend; answering removes the nomination.
class _Nominations {
  _Nominations(FakeBackend backend) {
    final o = backend.overrides;
    o['/api/v1/courier/nominations'] = (_) {
      final refusal = listRefusal;
      if (refusal != null) return reply(500, failure(refusal));
      return reply(200, ok(pending));
    };
    for (final answer in ['accept', 'decline']) {
      o['/api/v1/courier/nominations/n1/$answer'] = (_) {
        answers.add(answer);
        final refusal = answerRefusal;
        if (refusal != null) return reply(409, failure(refusal));
        pending.clear();
        return reply(200, ok(answer == 'accept' ? _courier : {'ok': true}));
      };
    }
  }

  final pending = <Map<String, Object?>>[];
  final answers = <String>[];
  String? listRefusal;
  String? answerRefusal;

  static const _courier = <String, Object?>{
    'userId': '9a0e5f3c-1b2d-4c3e-8f40-000000000001',
    'displayName': 'Saleh',
    'phone': '+967771234567',
    'cityId': '5b5b5b5b-1111-4111-8111-000000000001',
    'status': 'APPLIED',
    'availability': 'OFFLINE',
    'vehicleType': 'MOTORCYCLE',
    'statusReason': null,
    'decidedAt': null,
    'location': null,
    'createdAt': '2026-11-26T09:00:00.000Z',
    'kind': 'MERCHANT',
    'employerMerchantId': 'aaaaaaaa-0000-4000-8000-000000000001',
    'employerName': 'Crater Grill',
    'employmentEndedAt': null,
  };
}
