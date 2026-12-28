import 'dart:async';

import 'package:dp_courier/app.dart';
import 'package:dp_courier/core/providers.dart';
import 'package:dp_courier/core/routing/gate.dart';
import 'package:dp_courier/core/routing/router.dart';
import 'package:dp_courier/features/jobs/offer_push.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/push.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'support/courier_api.dart';

/// T-MOBILE-013 in the courier app: taps on notifications, the offer push while the app is not
/// in front, and a build without Firebase settings.
const id = '0b7c8a52-4d5e-4f60-8a71-000000000001';

void main() {
  late FakePushMessaging messaging;
  late PushController push;

  Future<(FakeBackend, CourierApi)> start(
    WidgetTester tester, {
    bool signedIn = true,
    Map<String, Object?>? first,
  }) async {
    messaging = FakePushMessaging()..first = first;
    final (backend, api, _) = await launch(
      tester,
      signedIn: signedIn,
      extra: [
        pushProvider.overrideWith((ref) {
          push = PushController(
            messaging: messaging,
            api: ref.watch(mobileApiProvider),
            stores: PushStores(
              registration: MemoryValueStore(),
              pendingDelete: MemoryValueStore(),
              asked: MemoryValueStore(),
            ),
            notices: FakeNotices(),
            languageCode: () => 'ar',
            offers: true,
          );
          FakeDeviceTokens(
            ref.watch(mobileApiProvider).http.httpClientAdapter as FakeBackend,
          );
          unawaited(push.start());
          return push;
        }),
      ],
    );
    await settle(tester);
    return (backend, api);
  }

  /// The screen on top.
  String location(WidgetTester tester) =>
      ProviderScope.containerOf(tester.element(find.byType(CourierApp)))
          .read(routerProvider)
          .routerDelegate
          .currentConfiguration
          .last
          .matchedLocation;

  final targets = <Map<String, Object?>, String>{
    {'type': 'DELIVERY_CUSTOMER_MESSAGE', 'deliveryId': id}: Routes.chat(id),
    {'type': 'SUPPORT_TICKET_REPLIED', 'ticketId': id}: Routes.ticket(id),
    {'type': 'CASH_HAND_IN_TO_CONFIRM', 'handoverId': id}: Routes.cash,
    {'type': 'DELIVERY_OFFER', 'offerId': id}: Routes.work,
    {'type': 'DELIVERY_ASSIGNED', 'deliveryId': id}: Routes.work,
    {'type': 'WHATEVER', 'orderId': id}: Routes.notifications,
    {'type': 'DELIVERY_ASSIGNED', 'deliveryId': '../sign-in'}:
        Routes.notifications,
  };

  for (final MapEntry(key: data, value: path) in targets.entries) {
    testWidgets('closed: ${data['type']} opens $path', (tester) async {
      await start(tester, first: data);
      expect(location(tester), path);
      expect(push.pending.value, isNull);
    });

    testWidgets('in the background: ${data['type']} opens $path', (
      tester,
    ) async {
      await start(tester);
      messaging.taps.add(data);
      await settle(tester);
      expect(location(tester), path);
    });
  }

  testWidgets('tapped while signed out: opened after signing in', (
    tester,
  ) async {
    await start(
      tester,
      signedIn: false,
      first: {'type': 'CASH_HAND_IN_TO_CONFIRM'},
    );
    expect(location(tester), Routes.signIn);

    final container = ProviderScope.containerOf(
      tester.element(find.byType(CourierApp)),
    );
    await tester.runAsync(
      () => container
          .read(authRepositoryProvider)
          .signIn(phone: '771234567', password: 'a long password'),
    );
    await settle(tester);

    expect(location(tester), Routes.cash);
  });

  testWidgets('in front: no alert from the push; the job is read again', (
    tester,
  ) async {
    final (backend, _) = await start(tester);
    int reads() => backend.requests
        .where((r) => r.path == '/api/v1/courier/deliveries/current')
        .length;
    final before = reads();
    messaging.inFront.add({'type': 'DELIVERY_OFFER', 'offerId': id});
    await settle(tester);

    expect(alerts.pushed, isEmpty);
    expect(location(tester), Routes.work);
    expect(reads(), greaterThan(before));
  });

  testWidgets('without Firebase settings no device is registered', (
    tester,
  ) async {
    final (backend, _, _) = await launch(tester);
    expect(
      backend.requests.where((r) => r.path.contains('device-tokens')),
      isEmpty,
    );
    expect(alerts.permissionRequests, 0);
  });

  group('the offer push while the app is not in front', () {
    final sent = DateTime.utc(2026, 12, 26, 10);
    final data = {
      'type': 'DELIVERY_OFFER',
      'offerId': id,
      'deliveryId': id,
      'expiresAt': '2026-12-26T10:00:45.000Z',
    };

    Future<FakeAlerts> show(
      Map<String, Object?> data, {
      String? registration = 'registered',
    }) async {
      final alerts = FakeAlerts();
      await showOfferPush(
        data,
        sentAt: sent,
        registration: MemoryValueStore(registration),
        alerts: alerts,
        strings: ar,
      );
      return alerts;
    }

    test('shows that there is an offer, until it closes', () async {
      final alerts = await show(data);
      final shown = alerts.pushed.single;
      expect(shown.offerId, id);
      expect(shown.lifetime, const Duration(seconds: 45));
      expect(shown.text, '${ar.job.offerAlertTitle} | ${ar.job.offerPushBody}');
    });

    test('shows nothing after sign-out', () async {
      expect((await show(data, registration: null)).pushed, isEmpty);
    });

    test('shows nothing for malformed data', () async {
      for (final bad in <Map<String, Object?>>[
        {},
        {...data, 'offerId': 'nonsense'},
        {...data, 'expiresAt': 5},
        {...data, 'type': 'ORDER_ACCEPTED'},
      ]) {
        expect((await show(bad)).pushed, isEmpty, reason: '$bad');
      }
    });
  });
}
