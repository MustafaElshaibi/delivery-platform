import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  final now = DateTime.utc(2026, 11, 27, 12);
  final config = ApiConfig(
    baseUrl: Uri.parse('http://api.test'),
    app: ClientApp.courier,
  );

  Future<(LiveConnection, FakeRealtimeTransport, FakeBackend)> client({
    StoredSession? held,
  }) async {
    final backend = FakeBackend(refreshDelay: Duration.zero);
    final api = MobileApi.create(
      config,
      store: MemoryTokenStore(held),
      adapter: backend,
      now: () => now,
    );
    await api.session.restore();
    final transport = FakeRealtimeTransport();
    return (
      LiveConnection(
        session: api.session,
        config: config,
        transport: transport,
      ),
      transport,
      backend,
    );
  }

  test(
    'connects to the API origin on the realtime path with the access token',
    () async {
      final (rt, transport, _) = await client(
        held: heldSession(1, expiresAt: now.add(const Duration(minutes: 8))),
      );
      final statuses = <RealtimeStatus>[];
      rt.statuses.listen(statuses.add);

      rt.start();
      await transport.connect();

      expect(transport.origin, Uri.parse('http://api.test'));
      expect(transport.path, '/api/v1/socket');
      expect(transport.sentAuth.single, {'token': 'access-1'});
      expect(rt.isLive, isTrue);
      await Future<void>.delayed(Duration.zero);
      expect(statuses, [RealtimeStatus.connecting, RealtimeStatus.live]);
    },
  );

  test('a reconnect after the token expired sends a refreshed one', () async {
    final (rt, transport, backend) = await client(
      held: heldSession(1, expiresAt: now.add(const Duration(seconds: 10))),
    );

    rt.start();
    await transport.connect();
    transport.drop();
    expect(rt.status, RealtimeStatus.connecting);
    await transport.connect();

    // The first connect already refreshed (10 s is inside the skew); the reconnect reuses it.
    expect(transport.sentAuth.map((a) => a['token']), ['access-2', 'access-2']);
    expect(backend.refreshCalls, 1);
  });

  test('signed out: the connect is attempted without a token (the server refuses it)', () async {
    final (rt, transport, _) = await client();

    rt.start();
    await transport.connect();

    expect(transport.sentAuth.single, isEmpty);
  });

  test('server events reach the messages stream with their payload', () async {
    final (rt, transport, _) = await client(
      held: heldSession(1, expiresAt: now.add(const Duration(minutes: 8))),
    );
    final got = <RealtimeMessage>[];
    rt.messages.listen(got.add);
    rt.start();
    await transport.connect();

    transport.emit('delivery.offer_created', {
      'offerId': 'f1',
      'deliveryId': 'd1',
    });
    await Future<void>.delayed(Duration.zero);

    expect(got.single.event, 'delivery.offer_created');
    expect(got.single.payload['offerId'], 'f1');
  });

  test('start is idempotent; stop closes and reports offline', () async {
    final (rt, transport, _) = await client(
      held: heldSession(1, expiresAt: now.add(const Duration(minutes: 8))),
    );

    rt.start();
    rt.start();
    expect(transport.opens, 1);

    rt.stop();
    expect(transport.closes, 1);
    expect(rt.status, RealtimeStatus.offline);
    rt.stop();
    expect(transport.closes, 1);
  });
}
