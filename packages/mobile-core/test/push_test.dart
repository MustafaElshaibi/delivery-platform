import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/push.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_test/flutter_test.dart';

/// T-MOBILE-013: what a push may open, and the device token's life with the session, on a fake
/// messaging layer and a fake API.
const id = '0b7c8a52-4d5e-4f60-8a71-000000000001';

class _Rig {
  _Rig({TokenStore? store, PushStores? stores}) {
    devices = FakeDeviceTokens(backend);
    api = MobileApi.create(
      ApiConfig(baseUrl: Uri.parse('http://api.test'), app: ClientApp.customer),
      store:
          store ??
          MemoryTokenStore(heldSession(1, expiresAt: DateTime.utc(2100))),
      adapter: backend,
    );
    this.stores =
        stores ??
        PushStores(
          registration: MemoryValueStore(),
          pendingDelete: MemoryValueStore(),
          asked: MemoryValueStore(),
        );
  }

  final backend = FakeBackend(refreshDelay: Duration.zero);
  final messaging = FakePushMessaging();
  final notices = FakeNotices();
  late final FakeDeviceTokens devices;
  late final MobileApi api;
  late final PushStores stores;
  String language = 'ar';

  late final push = PushController(
    messaging: messaging,
    api: api,
    stores: stores,
    notices: notices,
    languageCode: () => language,
  );

  Future<void> start() async {
    await api.session.restore();
    await push.start();
    await settle();
  }

  Future<void> settle() async {
    await Future<void>.delayed(const Duration(milliseconds: 40));
    await push.idle;
  }

  Future<void> signOut() async {
    await api.session.signOut();
    await settle();
  }

  Future<void> signIn() async {
    await api.session.startSession(
      sessionId: id,
      accessToken: backend.liveAccess,
      accessTokenExpiresIn: 600,
      refreshToken: backend.liveRefresh,
    );
    await settle();
  }
}

void main() {
  group('configuration', () {
    test('needs all four settings; without them there is no push', () async {
      expect(
        PushConfig.from(apiKey: 'k', appId: 'a', senderId: '1', projectId: ''),
        isNull,
      );
      expect(
        PushConfig.from(apiKey: 'k', appId: 'a', senderId: '1', projectId: 'p'),
        isNotNull,
      );
      // This test build has no --dart-define: no controller, nothing asked, no error.
      expect(PushConfig.fromEnvironment(), isNull);
      final rig = _Rig();
      expect(
        await createPush(
          api: rig.api,
          app: 'customer',
          languageCode: () => 'ar',
        ),
        isNull,
      );
    });
  });

  group('what a tap opens', () {
    test('each known type with a well-formed id', () {
      expect(
        pushTarget({'type': 'ORDER_ACCEPTED', 'orderId': id}),
        const OrderTarget(id),
      );
      expect(
        pushTarget({'type': 'DELIVERY_ASSIGNED', 'deliveryId': id}),
        const DeliveryTarget(id),
      );
      expect(
        pushTarget({'type': 'DELIVERY_OFFER', 'offerId': id}),
        const OfferTarget(id),
      );
      expect(
        pushTarget({'type': 'SUPPORT_TICKET_REPLIED', 'ticketId': id}),
        const TicketTarget(id),
      );
      expect(
        pushTarget({'type': 'ITEM_CLAIM_DECIDED', 'orderId': id}),
        const OrderTarget(id),
      );
      expect(
        pushTarget({'type': 'ITEM_CLAIM_TO_ANSWER', 'claimId': id}),
        const ClaimsTarget(),
      );
      expect(
        pushTarget({'type': 'CASH_HAND_IN_TO_CONFIRM', 'handoverId': id}),
        const CashHandInTarget(),
      );
      expect(
        pushTarget({'type': 'COURIER_APPLICATION_APPROVED'}),
        const CourierApplicationTarget(),
      );
      expect(
        pushTarget({'type': 'MERCHANT_APPLICATION_REJECTED'}),
        const MerchantApplicationTarget(),
      );
    });

    test('anything unknown or malformed opens the notifications list', () {
      for (final data in <Map<String, Object?>>[
        {},
        {'type': 7},
        {'type': 'SOMETHING_NEW', 'orderId': id},
        {'type': 'ORDER_ACCEPTED'},
        {'type': 'ORDER_ACCEPTED', 'orderId': '../account'},
        {'type': 'ORDER_ACCEPTED', 'orderId': '$id?x=1'},
        {'type': 'ORDER_ACCEPTED', 'orderId': 12},
        {'type': 'SUPPORT_TICKET_REPLIED', 'ticketId': 'new'},
        {'type': 'DELIVERY_COURIER_MESSAGE', 'orderId': '../x'},
        {'type': 'DELIVERY_CUSTOMER_MESSAGE'},
        {'type': 'DELIVERY_OFFER', 'offerId': ''},
      ]) {
        expect(pushTarget(data), const NotificationsTarget(), reason: '$data');
      }
    });

    test(
      'a live offer keeps the server\'s lifetime, whatever the phone says',
      () {
        final sent = DateTime.utc(2026, 12, 26, 10);
        final data = {
          'type': 'DELIVERY_OFFER',
          'offerId': id,
          'deliveryId': id,
          'expiresAt': '2026-12-26T10:00:45.000Z',
        };
        final wrongClock = DateTime.utc(2030);
        expect(
          OfferPush.parse(data, sentAt: sent, now: () => wrongClock)?.lifetime,
          const Duration(seconds: 45),
        );
        expect(OfferPush.parse(data, now: () => wrongClock), isNull);
        expect(
          OfferPush.parse(data, sentAt: DateTime.utc(2026, 12, 26, 11)),
          isNull,
        );
        expect(
          OfferPush.parse({
            ...data,
            'expiresAt': '2027-01-01T00:00:00Z',
          }, sentAt: sent)?.lifetime,
          const Duration(minutes: 2),
        );
        for (final bad in [
          {...data, 'expiresAt': 'soon'},
          {...data, 'offerId': 'x'},
          {...data, 'type': 'ORDER_ACCEPTED'},
        ]) {
          expect(OfferPush.parse(bad, sentAt: sent), isNull);
        }
        expect(offerNotificationId(id), offerNotificationId(id.toUpperCase()));
        expect(offerNotificationId(id), greaterThan(0));
      },
    );
  });

  group('the device token', () {
    test('is registered after sign-in, in the app\'s language', () async {
      final rig = _Rig(store: MemoryTokenStore())..language = 'en';
      await rig.start();
      expect(rig.devices.calls, isEmpty);

      await rig.signIn();

      expect(rig.devices.calls, ['POST ${rig.messaging.token}']);
      final request = rig.backend.requests.last;
      expect(request.data, contains('"locale":"en"'));
      expect(request.data, contains('"platform":"ANDROID"'));
      expect(rig.notices.languageCode, 'en');
      // Registering asks for nothing.
      expect(rig.messaging.permissionRequests, 0);
    });

    test('a changed token replaces the old one of this device', () async {
      final rig = _Rig();
      await rig.start();

      rig.messaging.token = 'fcm-token-rotated-000000002';
      rig.messaging.refreshes.add(rig.messaging.token!);
      await rig.settle();

      expect(rig.devices.calls.last, 'PUT fcm-token-rotated-000000002');
      expect(rig.devices.calls, hasLength(2));
    });

    test('a device the server forgot is registered again', () async {
      final rig = _Rig();
      await rig.start();
      rig.devices.refreshGone = true;

      rig.messaging.token = 'fcm-token-rotated-000000003';
      rig.messaging.refreshes.add(rig.messaging.token!);
      await rig.settle();

      expect(rig.devices.calls.sublist(1), [
        'PUT fcm-token-rotated-000000003',
        'POST fcm-token-rotated-000000003',
      ]);
    });

    test('sign-out revokes it with the old session and deletes it', () async {
      final rig = _Rig();
      await rig.start();

      await rig.signOut();
      await eventually(() => rig.backend.events.contains('server: logout'));

      expect(rig.devices.calls.last, 'DELETE Bearer access-1');
      expect(rig.messaging.deletions, 1);
      expect(rig.notices.cancelled, 1);
      expect(await rig.stores.registration.read(), isNull);
      expect(await rig.stores.pendingDelete.read(), isNull);
    });

    test('an expired access token is renewed for the revocation', () async {
      final rig = _Rig(
        store: MemoryTokenStore(heldSession(1, expiresAt: DateTime.utc(2000))),
      );
      await rig.api.session.restore();
      await rig.push.start();
      await rig.settle();
      // Make the held access token stale again for the sign-out.
      await rig.api.session.startSession(
        sessionId: id,
        accessToken: 'stale',
        accessTokenExpiresIn: 0,
        refreshToken: rig.backend.liveRefresh,
      );
      await rig.settle();

      await rig.signOut();
      await eventually(() => rig.backend.events.contains('server: logout'));

      expect(rig.devices.calls.last, 'DELETE Bearer ${rig.backend.liveAccess}');
    });

    test(
      'offline sign-out is not held up; the token is deleted later',
      () async {
        final rig = _Rig();
        await rig.start();
        rig.messaging.offline = true;
        rig.backend.overrides['/api/v1/auth/logout'] = (_) =>
            throw StateError('offline');
        rig.backend.overrides['/api/v1/me/device-tokens/'
            '${FakeDeviceTokens.deviceId}'] = (_) =>
            throw StateError('offline');

        await rig.api.session.signOut();
        expect(rig.api.session.state, isA<SignedOut>());
        await rig.settle();

        expect(await rig.stores.registration.read(), isNull);
        expect(await rig.stores.pendingDelete.read(), isNotNull);

        // The next start, back online and still signed out.
        rig.messaging.offline = false;
        await rig.push.sync();
        expect(rig.messaging.deletions, 1);
        expect(await rig.stores.pendingDelete.read(), isNull);
      },
    );

    test('the next person on the phone gets a new token', () async {
      final rig = _Rig();
      await rig.start();
      final first = rig.messaging.token;
      await rig.signOut();

      await rig.signIn();

      expect(rig.messaging.token, isNot(first));
      expect(
        rig.devices.calls.where((c) => c.startsWith('POST')).last,
        'POST ${rig.messaging.token}',
      );
    });

    test('a provider or API failure reaches nobody', () async {
      final rig = _Rig();
      rig.backend.overrides['/api/v1/me/device-tokens'] = (_) =>
          reply(500, failure('INTERNAL'));
      await rig.start();
      expect(rig.api.session.state, isA<SignedIn>());
      rig.messaging.token = null;
      await rig.push.sync();
      expect(await rig.stores.registration.read(), isNull);
    });
  });

  test('the permission is asked once, and a refusal changes nothing', () async {
    final rig = _Rig();
    rig.messaging.allow = false;
    await rig.start();

    await rig.push.requestPermissionOnce();
    await rig.push.requestPermissionOnce();

    expect(rig.messaging.permissionRequests, 1);
    expect(rig.devices.calls, hasLength(1));
  });

  test('taps wait to be opened; signing out drops them', () async {
    final rig = _Rig();
    rig.messaging.first = {'type': 'ORDER_ACCEPTED', 'orderId': id};
    await rig.start();
    // Closed.
    expect(rig.push.pending.value, const OrderTarget(id));
    // In the background.
    rig.messaging.taps.add({'type': 'SUPPORT_TICKET_RESOLVED', 'ticketId': id});
    await rig.settle();
    expect(rig.push.pending.value, const TicketTarget(id));
    // A notification the app put on screen itself.
    rig.notices.onTap!({'type': 'DELIVERY_OFFER', 'offerId': id});
    expect(rig.push.pending.value, const OfferTarget(id));
    // In front: nothing to open, something to refetch.
    final received = <Map<String, Object?>>[];
    rig.push.received.listen(received.add);
    rig.messaging.inFront.add({'type': 'ORDER_DELIVERED', 'orderId': id});
    await rig.settle();
    expect(received, hasLength(1));

    await rig.signOut();
    expect(rig.push.pending.value, isNull);
  });
}
