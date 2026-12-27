import 'dart:convert';

import 'package:dio/dio.dart';

import 'package:dp_customer/core/routing/gate.dart';
import 'package:dp_customer/features/courier_application/courier_application_strings.dart';
import 'package:dp_customer/features/nominations/nomination_strings.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/harness.dart';
import 'support/shop_api.dart';

/// T-MOBILE-008: applying to deliver, and every state an application can be in.
void main() {
  final arC = CourierApplicationStrings.forLocale(const Locale('ar'));
  final enC = CourierApplicationStrings.forLocale(const Locale('en'));
  final enN = NominationStrings.forLocale(const Locale('en'));
  const path = '/api/v1/me/courier-application';
  const cityId = 'c1c1c1c1-0000-4000-8000-000000000001';

  Map<String, Object?> courier(
    String status, {
    String? reason,
    String? employer,
    bool ended = false,
  }) => {
    'userId': me['id'],
    'displayName': 'Ahmed',
    'phone': '+967771234567',
    'cityId': cityId,
    'status': status,
    'availability': 'OFFLINE',
    'vehicleType': 'MOTORCYCLE',
    'statusReason': reason,
    'decidedAt': null,
    'location': null,
    'createdAt': '2026-12-01T09:00:00.000Z',
    'kind': employer == null ? 'PLATFORM' : 'MERCHANT',
    'employerMerchantId': employer == null
        ? null
        : 'aaaaaaaa-0000-4000-8000-000000000001',
    'employerName': employer,
    'employmentEndedAt': ended ? '2026-12-10T09:00:00.000Z' : null,
  };

  /// A signed-in customer on the application screen. [server] holds the profile (null: never
  /// applied); [refusals] answer the next sends.
  Future<_Server> open(
    WidgetTester tester, {
    Map<String, Object?>? profile,
    Locale locale = const Locale('en'),
    bool verified = true,
    void Function(_Server server)? before,
  }) async {
    final backend = FakeBackend(refreshDelay: Duration.zero);
    ShopApi(backend, verified: verified);
    final server = _Server()..profile = profile;
    backend.overrides[path] = (r) {
      if (r.method == 'GET') {
        if (server.readRefusals.isNotEmpty) {
          return server.readRefusals.removeAt(0)();
        }
        return server.profile == null
            ? reply(404, failure('COURIER_NOT_FOUND'))
            : reply(200, ok(server.profile));
      }
      server.sent.add(jsonDecode(r.data as String) as Map<String, Object?>);
      if (server.refusals.isNotEmpty) return server.refusals.removeAt(0)();
      server.profile = courier('APPLIED');
      return reply(201, ok(server.profile));
    };
    backend.overrides['$path/cities'] = (_) => reply(200, ok(server.cities));
    before?.call(server);
    await launch(
      tester,
      backend: backend,
      store: signedInStore(),
      locale: locale,
    );
    await tapKey(tester, 'open-account');
    await tester.ensureVisible(find.byKey(const Key('account-courier')));
    await tester.pump();
    await tapKey(tester, 'account-courier');
    return server;
  }

  Future<void> choose(WidgetTester tester, String key, String option) async {
    await tester.ensureVisible(find.byKey(Key(key)));
    await tester.tap(find.byKey(Key(key)));
    await settle(tester);
    await tester.tap(find.text(option).last);
    await settle(tester);
  }

  testWidgets('Arabic, right to left: what is needed, and the form', (
    tester,
  ) async {
    await open(tester, locale: const Locale('ar'));
    expect(find.text(arC.intro), findsOneWidget);
    expect(find.text(arC.needs), findsOneWidget);
    expect(
      Directionality.of(tester.element(find.text(arC.intro))),
      TextDirection.rtl,
    );
    await tester.tap(find.byKey(const Key('application-city')));
    await settle(tester);
    expect(find.text('عدن'), findsWidgets);
  });

  testWidgets('each field is required, then the application waits', (
    tester,
  ) async {
    final server = await open(tester);
    await tapKey(tester, 'send-application');
    expect(find.text(enC.chooseCity), findsWidgets);
    expect(find.text(enC.chooseVehicle), findsWidgets);
    expect(server.sent, isEmpty);

    await choose(tester, 'application-city', 'Aden');
    await choose(tester, 'application-vehicle', enN.vehicleName('MOTORCYCLE'));
    await tapKey(tester, 'send-application');

    expect(server.sent.single, {'cityId': cityId, 'vehicleType': 'MOTORCYCLE'});
    expect(find.text(enC.waitingTitle), findsOneWidget);
    expect(find.byKey(const Key('send-application')), findsNothing);
  });

  testWidgets('the server\'s refusals are shown, per field where it says', (
    tester,
  ) async {
    final server = await open(
      tester,
      before: (s) => s.refusals.addAll([
        () => reply(
          400,
          failure(
            'VALIDATION_FAILED',
            details: [
              {'field': 'vehicleType', 'issue': 'not allowed'},
            ],
          ),
        ),
        () => reply(404, failure('CITY_NOT_FOUND')),
      ]),
    );
    await choose(tester, 'application-city', 'Aden');
    await choose(tester, 'application-vehicle', enN.vehicleName('CAR'));
    await tapKey(tester, 'send-application');
    // Under the field, and as the chosen-vehicle prompt only.
    expect(find.text(enC.chooseVehicle), findsOneWidget);
    await tapKey(tester, 'send-application');
    expect(find.text(enC.forCode('CITY_NOT_FOUND')!), findsOneWidget);
    expect(server.sent, hasLength(2));
  });

  testWidgets('sent before: the state is read again', (tester) async {
    final server = await open(tester);
    server.refusals.add(() {
      server.profile = courier('APPLIED');
      return reply(409, failure('COURIER_APPLICATION_EXISTS'));
    });
    await choose(tester, 'application-city', 'Aden');
    await choose(tester, 'application-vehicle', enN.vehicleName('CAR'));
    await tapKey(tester, 'send-application');
    expect(find.text(enC.waitingTitle), findsOneWidget);
  });

  testWidgets('no open city, an offline read and a refused one', (
    tester,
  ) async {
    await open(
      tester,
      before: (s) {
        s.cities.clear();
        s.readRefusals.add(() => reply(403, failure('FORBIDDEN')));
      },
    );
    expect(find.byKey(const Key('send-application')), findsNothing);
    await tapText(tester, en.retry);
    expect(find.text(enC.noCities), findsOneWidget);
  });

  testWidgets('offline: reading and sending say so', (tester) async {
    Never offline() => throw DioException.connectionError(
      requestOptions: RequestOptions(),
      reason: 'offline',
    );
    final server = await open(
      tester,
      before: (s) => s.readRefusals.add(offline),
    );
    expect(find.text(en.errOffline), findsOneWidget);
    await tapText(tester, en.retry);
    server.refusals.add(offline);
    await choose(tester, 'application-city', 'Aden');
    await choose(tester, 'application-vehicle', enN.vehicleName('CAR'));
    await tapKey(tester, 'send-application');
    expect(find.text(en.errOffline), findsOneWidget);
    expect(find.byKey(const Key('send-application')), findsOneWidget);
  });

  testWidgets('an unverified phone verifies first', (tester) async {
    final server = await open(tester, verified: false);
    expect(find.text(enC.verifyFirst), findsOneWidget);
    expect(find.byKey(const Key('send-application')), findsNothing);
    await tapKey(tester, 'application-verify');
    expect(server.sent, isEmpty);
    expect(Routes.afterVerify, contains(Routes.courierApplication));
  });

  testWidgets('waiting for a store courier names the store', (tester) async {
    await open(tester, profile: courier('APPLIED', employer: 'Crater Grill'));
    expect(find.text(enC.waitingTitle), findsOneWidget);
    expect(find.text(enC.employer('Crater Grill')), findsOneWidget);
    expect(
      find.text(enN.vehicle(enN.vehicleName('MOTORCYCLE'))),
      findsOneWidget,
    );
  });

  testWidgets('approved: work happens in the courier app', (tester) async {
    await open(tester, profile: courier('APPROVED', reason: 'Checked'));
    expect(find.text(enC.approvedTitle), findsOneWidget);
    expect(find.text(enC.approvedBody), findsOneWidget);
    // The approval note is not a message to the courier.
    expect(find.text(enC.reason('Checked')), findsNothing);
    expect(find.byKey(const Key('send-application')), findsNothing);
  });

  testWidgets('rejected shows the reason and may apply again', (tester) async {
    final server = await open(
      tester,
      profile: courier('REJECTED', reason: 'Area not served yet'),
    );
    expect(find.text(enC.rejectedTitle), findsOneWidget);
    expect(find.text(enC.reason('Area not served yet')), findsOneWidget);
    expect(find.text(enC.applyAgain), findsOneWidget);
    await choose(tester, 'application-city', 'Aden');
    await choose(tester, 'application-vehicle', enN.vehicleName('BICYCLE'));
    await tester.ensureVisible(find.byKey(const Key('send-application')));
    await tapKey(tester, 'send-application');
    expect(server.sent.single['vehicleType'], 'BICYCLE');
    expect(find.text(enC.waitingTitle), findsOneWidget);
  });

  testWidgets('suspended offers no new application', (tester) async {
    await open(tester, profile: courier('SUSPENDED', reason: 'Complaint'));
    expect(find.text(enC.suspendedTitle), findsOneWidget);
    expect(find.text(enC.reason('Complaint')), findsOneWidget);
    expect(find.byKey(const Key('send-application')), findsNothing);
  });

  testWidgets('an ended employment may apply again', (tester) async {
    await open(
      tester,
      profile: courier('APPROVED', employer: 'Crater Grill', ended: true),
    );
    expect(find.text(enC.endedTitle), findsOneWidget);
    expect(find.text(enC.approvedTitle), findsNothing);
    expect(find.byKey(const Key('send-application')), findsOneWidget);
  });

  testWidgets('a waiting nomination is linked, not repeated', (tester) async {
    final backend = FakeBackend(refreshDelay: Duration.zero);
    ShopApi(backend);
    backend.overrides[path] = (_) => reply(404, failure('COURIER_NOT_FOUND'));
    backend.overrides['$path/cities'] = (_) => reply(200, ok(<Object?>[]));
    backend.overrides['/api/v1/courier/nominations'] = (_) => reply(
      200,
      ok([
        {
          'id': 'n1',
          'merchantId': 'aaaaaaaa-0000-4000-8000-000000000001',
          'merchantName': 'Crater Grill',
          'allBranches': true,
          'branches': <Object?>[],
          'vehicleType': 'CAR',
          'expiresAt': '2027-01-01T09:00:00.000Z',
          'createdAt': '2026-12-01T09:00:00.000Z',
        },
      ]),
    );
    await launch(
      tester,
      backend: backend,
      store: signedInStore(),
      locale: const Locale('en'),
    );
    await tapKey(tester, 'open-account');
    await tester.ensureVisible(find.byKey(const Key('account-courier')));
    await tester.pump();
    await tapKey(tester, 'account-courier');
    await tapKey(tester, 'open-nominations');
    expect(find.text('Crater Grill'), findsOneWidget);
  });
}

class _Server {
  Map<String, Object?>? profile;
  final cities = <Map<String, Object?>>[
    {
      'id': 'c1c1c1c1-0000-4000-8000-000000000001',
      'nameAr': 'عدن',
      'nameEn': 'Aden',
    },
  ];
  final sent = <Map<String, Object?>>[];
  final refusals = <ResponseBody Function()>[];
  final readRefusals = <ResponseBody Function()>[];
}
