import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:dp_customer/features/merchant_application/merchant_application_strings.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/harness.dart';
import 'support/shop_api.dart';

/// T-MERCHANT-009: "Add your store", and every state an application can be in.
void main() {
  final arM = MerchantApplicationStrings.forLocale(const Locale('ar'));
  final enM = MerchantApplicationStrings.forLocale(const Locale('en'));
  const path = '/api/v1/me/merchant-application';

  testWidgets('Arabic, right to left: the account entry, then the form', (
    tester,
  ) async {
    await openStore(tester, locale: const Locale('ar'));
    expect(find.text(arM.intro), findsOneWidget);
    expect(
      Directionality.of(tester.element(find.text(arM.intro))),
      TextDirection.rtl,
    );
    expect(find.text('مطعم'), findsOneWidget);
    expect(find.byIcon(Icons.restaurant_rounded), findsOneWidget);
  });

  testWidgets('required fields, confirmation, then the application waits', (
    tester,
  ) async {
    final server = await openStore(tester);
    await press(tester, 'merchant-send');
    expect(find.text(enM.chooseKind), findsOneWidget);
    expect(find.text(enM.choosePosition), findsOneWidget);
    expect(find.text(enM.addressShort), findsOneWidget);
    expect(server.sent, isEmpty);

    await fill(tester);
    await press(tester, 'merchant-send');
    expect(
      find.text(enM.confirmBody('Al Hay', 'Restaurant', 'Aden')),
      findsOneWidget,
    );
    await tapKey(tester, 'merchant-confirm');

    expect(server.sent.single, {
      'marketId': marketId,
      'cityId': cityId,
      'storeType': 'RESTAURANT',
      'name': 'Al Hay',
      'addressText': 'Crater, Arwa Street',
      'location': {'lat': 12.7797, 'lng': 45.0367},
    });
    expect(find.text(enM.waitingTitle), findsOneWidget);
    expect(
      find.text(enM.documentName('COMMERCIAL_REGISTRATION')),
      findsOneWidget,
    );
    expect(find.text(enM.documentState('MISSING')), findsOneWidget);
    expect(find.text(enM.consoleNoUrl), findsOneWidget);
    expect(find.byKey(const Key('merchant-send')), findsNothing);
  });

  testWidgets('a retry of the same form keeps its idempotency key', (
    tester,
  ) async {
    final server = await openStore(tester);
    Never offline() => throw DioException.connectionError(
      requestOptions: RequestOptions(),
      reason: 'offline',
    );
    server.refusals.add(offline);
    await fill(tester);
    await press(tester, 'merchant-send');
    await tapKey(tester, 'merchant-confirm');
    expect(find.text(en.errOffline), findsOneWidget);
    await press(tester, 'merchant-send');
    await tapKey(tester, 'merchant-confirm');
    expect(server.keys, hasLength(2));
    expect(server.keys.toSet(), hasLength(1));
    expect(find.text(enM.waitingTitle), findsOneWidget);
  });

  testWidgets('refusals are shown; one that was sent before is read again', (
    tester,
  ) async {
    final server = await openStore(tester);
    server.refusals.add(() => reply(422, failure('STORE_TYPE_NOT_AVAILABLE')));
    await fill(tester);
    await press(tester, 'merchant-send');
    await tapKey(tester, 'merchant-confirm');
    expect(find.text(enM.forCode('STORE_TYPE_NOT_AVAILABLE')!), findsOneWidget);

    server.refusals.add(() {
      server.application = application('PENDING_REVIEW');
      return reply(409, failure('MERCHANT_APPLICATION_EXISTS'));
    });
    await press(tester, 'merchant-send');
    await tapKey(tester, 'merchant-confirm');
    expect(find.text(enM.waitingTitle), findsOneWidget);
  });

  testWidgets('rejected: the reason, and the form only while one is allowed', (
    tester,
  ) async {
    await openStore(
      tester,
      existing: application('REJECTED', reason: 'No papers', mayApply: true),
    );
    expect(find.text(enM.rejectedTitle), findsOneWidget);
    expect(find.text(enM.reason('No papers')), findsOneWidget);
    expect(find.byKey(const Key('merchant-send')), findsOneWidget);
  });

  testWidgets('rejected at the limit: no form', (tester) async {
    await openStore(
      tester,
      existing: application('REJECTED', reason: 'No papers'),
    );
    expect(find.text(enM.noMoreNow), findsOneWidget);
    expect(find.byKey(const Key('merchant-send')), findsNothing);
  });

  testWidgets('approved, with a console address and a sign-in email', (
    tester,
  ) async {
    await openStore(
      tester,
      existing: application(
        'APPROVED',
        console: 'https://stores.example.test',
        email: 'me@example.test',
      ),
    );
    expect(find.text(enM.approvedTitle), findsOneWidget);
    expect(
      find.text(enM.console('https://stores.example.test')),
      findsOneWidget,
    );
    expect(find.text(enM.signIn('me@example.test')), findsOneWidget);
    expect(find.byKey(const Key('merchant-email')), findsNothing);
  });

  testWidgets('adds and confirms the email the console signs in with', (
    tester,
  ) async {
    final server = await openStore(
      tester,
      existing: application('PENDING_REVIEW'),
    );
    await enter(tester, 'merchant-email', 'me@example.test');
    await enter(tester, 'merchant-password', 'long passphrase here');
    await press(tester, 'merchant-email-send');
    expect(find.text(enM.codeSent('me@example.test')), findsOneWidget);
    await enter(tester, 'code', '123456');
    await press(tester, 'merchant-email-send');
    expect(server.emailCalls, ['step-up', 'change', 'confirm']);
    expect(find.text(enM.signIn('me@example.test')), findsOneWidget);
  });

  testWidgets('unverified phone: verify first', (tester) async {
    await openStore(tester, verified: false);
    expect(find.text(enM.verifyFirst), findsOneWidget);
    expect(find.byKey(const Key('merchant-send')), findsNothing);
  });

  testWidgets('offline read can be retried; no city says so', (tester) async {
    final server = await openStore(tester, offlineFirst: true);
    expect(find.text(en.errOffline), findsOneWidget);
    server.markets.clear();
    await tapText(tester, en.retry);
    expect(find.text(enM.noCities), findsOneWidget);
    expect(sentPaths(server).where((p) => p == path), isNotEmpty);
  });

  testWidgets('large text does not overflow', (tester) async {
    tester.platformDispatcher.textScaleFactorTestValue = 2;
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    tester.view.physicalSize = const Size(1080, 2280);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
    await openStore(tester, locale: const Locale('ar'));
    expect(tester.takeException(), isNull);
  });
}

const marketId = 'aaaaaaaa-1111-4000-8000-000000000001';
const cityId = 'c1c1c1c1-0000-4000-8000-000000000001';

Map<String, Object?> application(
  String state, {
  String? reason,
  String? console,
  String? email,
  bool mayApply = false,
}) => {
  'id': 'bbbbbbbb-0000-4000-8000-000000000001',
  'merchantId': 'bbbbbbbb-0000-4000-8000-000000000002',
  'state': state,
  'name': 'Al Hay',
  'nameAr': 'مطعم الحي',
  'storeType': {
    'code': 'RESTAURANT',
    'name': 'Restaurant',
    'nameAr': 'مطعم',
    'icon': 'restaurant',
  },
  'cityId': cityId,
  'cityNameAr': 'عدن',
  'cityNameEn': 'Aden',
  'submittedAt': '2026-12-20T09:00:00.000Z',
  'decidedAt': state == 'PENDING_REVIEW' ? null : '2026-12-21T09:00:00.000Z',
  'reason': reason,
  'documents': [
    {'type': 'COMMERCIAL_REGISTRATION', 'status': 'MISSING'},
  ],
  'consoleUrl': console,
  'signInEmail': email,
  'mayApplyAgain': mayApply,
};

class StoreServer {
  Map<String, Object?>? application;
  final markets = <Map<String, Object?>>[
    {
      'marketId': marketId,
      'cities': [
        {'id': cityId, 'nameAr': 'عدن', 'nameEn': 'Aden'},
      ],
      'storeTypes': [
        {
          'code': 'RESTAURANT',
          'name': 'Restaurant',
          'nameAr': 'مطعم',
          'icon': 'restaurant',
        },
      ],
    },
  ];
  final sent = <Map<String, Object?>>[];
  final keys = <String>[];
  final emailCalls = <String>[];
  final refusals = <ResponseBody Function()>[];
  late FakeBackend backend;
}

Iterable<String> sentPaths(StoreServer s) =>
    s.backend.requests.map((r) => r.path);

/// A signed-in customer on the "Add your store" screen.
Future<StoreServer> openStore(
  WidgetTester tester, {
  Map<String, Object?>? existing,
  Locale locale = const Locale('en'),
  bool verified = true,
  bool offlineFirst = false,
}) async {
  const path = '/api/v1/me/merchant-application';
  final backend = FakeBackend(refreshDelay: Duration.zero);
  ShopApi(backend, verified: verified);
  final server = StoreServer()
    ..application = existing
    ..backend = backend;
  var fail = offlineFirst;
  backend.overrides[path] = (r) {
    if (r.method == 'GET') {
      if (fail) {
        fail = false;
        throw DioException.connectionError(
          requestOptions: r,
          reason: 'offline',
        );
      }
      return server.application == null
          ? reply(404, failure('MERCHANT_APPLICATION_NOT_FOUND'))
          : reply(200, ok(server.application));
    }
    server.keys.add(r.headers['Idempotency-Key'] as String);
    if (server.refusals.isNotEmpty) return server.refusals.removeAt(0)();
    server.sent.add(jsonDecode(r.data as String) as Map<String, Object?>);
    server.application = application('PENDING_REVIEW');
    return reply(201, ok(server.application));
  };
  backend.overrides['$path/options'] = (_) =>
      reply(200, ok({'markets': server.markets}));
  backend.overrides['/api/v1/auth/step-up'] = (_) {
    server.emailCalls.add('step-up');
    return reply(200, ok({'status': 'ok'}));
  };
  backend.overrides['/api/v1/me/email/change'] = (_) {
    server.emailCalls.add('change');
    return reply(202, ok({'challengeId': 'ch-1'}));
  };
  backend.overrides['/api/v1/me/verifications/ch-1/confirm'] = (_) {
    server.emailCalls.add('confirm');
    server.application = {
      ...server.application!,
      'signInEmail': 'me@example.test',
    };
    return reply(200, ok({'status': 'ok'}));
  };
  await launch(
    tester,
    backend: backend,
    store: signedInStore(),
    locale: locale,
  );
  await tapKey(tester, 'open-account');
  await tester.ensureVisible(find.byKey(const Key('account-merchant')));
  await tester.pump();
  await tapKey(tester, 'account-merchant');
  return server;
}

Future<void> press(WidgetTester tester, String key) async {
  await tester.ensureVisible(find.byKey(Key(key)));
  await tester.pump();
  await tapKey(tester, key);
}

Future<void> enter(WidgetTester tester, String key, String text) async {
  await tester.ensureVisible(find.byKey(Key(key)));
  await tester.enterText(find.byKey(Key(key)), text);
  await settle(tester);
}

/// Every required field (one city is preselected).
Future<void> fill(WidgetTester tester) async {
  await press(tester, 'merchant-kind-RESTAURANT');
  await enter(tester, 'merchant-name', 'Al Hay');
  await enter(tester, 'merchant-address', 'Crater, Arwa Street');
  await press(tester, 'merchant-locate');
}
