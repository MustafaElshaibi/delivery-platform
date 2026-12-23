import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:dp_mobile_core/testing.dart';

final _uuidV4 = RegExp(
  r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
);

void main() {
  final now = DateTime.utc(2026, 11, 26, 12);
  final config = ApiConfig(
    baseUrl: Uri.parse('http://api.test'),
    app: ClientApp.customer,
  );
  final later = now.add(const Duration(minutes: 8));

  late FakeBackend backend;
  setUp(() => backend = FakeBackend());

  Future<MobileApi> signedInApi(TokenStore store, {ApiConfig? using}) async {
    final api = MobileApi.create(
      using ?? config,
      store: store,
      adapter: backend,
      now: () => now,
    );
    await api.session.restore();
    return api;
  }

  Future<String> profileName(MobileApi api) async =>
      (await callApi(() => api.api.me.meProfile())).data.displayName;

  group('single-flight refresh', () {
    test(
      'concurrent 401s share exactly one refresh, stored before the retries',
      () async {
        // The device's access token was revoked on the server; its refresh token is live.
        final store = RecordingStore(
          backend.events,
          StoredSession(
            sessionId: 's',
            accessToken: 'access-stale',
            accessTokenExpiresAt: later,
            refreshToken: 'refresh-1',
          ),
        );
        final api = await signedInApi(store);

        final names = await Future.wait(
          List.generate(5, (_) => profileName(api)),
        );

        expect(names, everyElement('Ahmed'));
        expect(backend.refreshCalls, 1);
        expect(backend.revoked, isFalse);
        expect((await store.read())!.refreshToken, 'refresh-2');
        final wrote = backend.events.indexOf('store: wrote refresh-2');
        final firstRetry = backend.events.indexOf(
          'server: 200 /api/v1/me (Bearer access-2)',
        );
        expect(wrote, greaterThanOrEqualTo(0));
        expect(wrote, lessThan(firstRetry), reason: backend.events.join('\n'));
        expect(api.session.state, isA<SignedIn>());
      },
    );

    test(
      'a refused refresh ends the session once and is never retried',
      () async {
        backend.revoked =
            true; // revoked elsewhere (another device signed it out)
        final store = RecordingStore(
          backend.events,
          heldSession(1, expiresAt: later),
        );
        final api = await signedInApi(store);

        final results = await Future.wait(
          List.generate(
            3,
            (_) =>
                profileName(api)
                    .then<Object>((n) => n, onError: (Object e) => e),
          ),
        );

        expect(results, everyElement(isA<SessionEnded>()));
        expect(backend.refreshCalls, 1);
        expect(await store.read(), isNull);
        expect(api.session.state, const SignedOut(SignOutReason.sessionEnded));
      },
    );

    test(
      'refreshes before sending when the access token is about to expire',
      () async {
        final store = RecordingStore(
          backend.events,
          heldSession(1, expiresAt: now.add(const Duration(seconds: 10))),
        );
        final api = await signedInApi(store);

        expect(await profileName(api), 'Ahmed');
        expect(backend.requests.map((r) => r.path), [
          '/api/v1/auth/refresh',
          '/api/v1/me',
        ]);
        expect(
          backend.requests.last.headers['Authorization'],
          'Bearer access-2',
        );
      },
    );

    test('a 401 on the retried request ends the session (no loop)', () async {
      backend.overrides['/api/v1/me'] = (_) =>
          reply(401, failure('UNAUTHENTICATED'));
      final store = MemoryTokenStore(heldSession(1, expiresAt: later));
      final api = await signedInApi(store);

      await expectLater(profileName(api), throwsA(isA<SessionEnded>()));
      expect(backend.refreshCalls, 1);
      expect(
        backend.requests.where((r) => r.path == '/api/v1/me'),
        hasLength(2),
      );
      expect(await store.read(), isNull);
    });

    test('an offline refresh keeps the session for a later try', () async {
      backend.overrides['/api/v1/auth/refresh'] = (o) => throw DioException(
        requestOptions: o,
        type: DioExceptionType.connectionError,
      );
      final store = MemoryTokenStore(heldSession(1, expiresAt: now));
      final api = await signedInApi(store);

      await expectLater(profileName(api), throwsA(isA<NetworkUnavailable>()));
      expect((await store.read())!.refreshToken, 'refresh-1');
      expect(api.session.state, isA<SignedIn>());
    });

    test('signing out during a refresh leaves no session behind', () async {
      final store = RecordingStore(
        backend.events,
        heldSession(1, expiresAt: now),
      );
      final api = await signedInApi(store);

      final call = profileName(api)
          .then<Object>((n) => n, onError: (Object e) => e);
      await Future<void>.delayed(const Duration(milliseconds: 1));
      await api.session.signOut();
      await call;

      expect(await store.read(), isNull);
      expect(api.session.state, const SignedOut(SignOutReason.userSignedOut));
    });

    test(
      'an authenticated call while signed out fails without a request',
      () async {
        final api = await signedInApi(MemoryTokenStore());
        await expectLater(profileName(api), throwsA(isA<SessionEnded>()));
        expect(backend.requests, isEmpty);
      },
    );
  });

  group('sign-in', () {
    test(
      'stores the tokens and sends the app client type, without a bearer token',
      () async {
        backend.overrides['/api/v1/auth/login'] = (_) =>
            reply(200, ok(tokens(1)));
        final store = MemoryTokenStore();
        final api = await signedInApi(store);

        final result = await api.session.signIn(
          identifier: '+967771234567',
          password: 'secret-pass',
        );

        expect(result, isA<SignInSucceeded>());
        final login = backend.requests.single;
        expect(
          (jsonDecode(login.data as String) as Map)['clientType'],
          'CUSTOMER_APP',
        );
        expect(login.headers.containsKey('Authorization'), isFalse);
        expect((await store.read())!.refreshToken, 'refresh-1');
        expect(api.session.state, isA<SignedIn>());
        expect(await profileName(api), 'Ahmed');
      },
    );

    test('the courier app signs in as COURIER_APP', () async {
      backend.overrides['/api/v1/auth/login'] = (_) =>
          reply(200, ok(tokens(1)));
      final courier = ApiConfig(
        baseUrl: Uri.parse('http://api.test'),
        app: ClientApp.courier,
      );
      final api = await signedInApi(MemoryTokenStore(), using: courier);

      await api.session.signIn(
        identifier: '+967771234567',
        password: 'secret-pass',
      );

      expect(
        (jsonDecode(backend.requests.single.data as String)
            as Map)['clientType'],
        'COURIER_APP',
      );
    });

    test(
      'a wrong password is a plain rejection and never triggers a refresh',
      () async {
        backend.overrides['/api/v1/auth/login'] = (_) =>
            reply(401, failure('INVALID_CREDENTIALS'));
        final api = await signedInApi(MemoryTokenStore());

        await expectLater(
          api.session.signIn(
            identifier: '+967771234567',
            password: 'wrong-pass',
          ),
          throwsA(
            isA<ServerRejection>().having(
              (f) => f.code,
              'code',
              'INVALID_CREDENTIALS',
            ),
          ),
        );
        expect(backend.refreshCalls, 0);
        expect(api.session.state, const SignedOut());
      },
    );

    test('an account that must enrol MFA keeps no session and the partial one is revoked', () async {
      backend.overrides['/api/v1/auth/login'] = (_) =>
          reply(200, ok(tokens(1, mfa: 'ENROLLMENT_REQUIRED')));
      final store = MemoryTokenStore();
      final api = await signedInApi(store);

      expect(
        await api.session.signIn(
          identifier: '+967771234567',
          password: 'secret-pass',
        ),
        isA<SignInNeedsMfa>(),
      );
      await eventually(
        () => backend.requests.last.path == '/api/v1/auth/logout',
      );
      expect(await store.read(), isNull);
      expect(backend.requests.last.headers['Authorization'], 'Bearer access-1');
    });

    test(
      'sign-out revokes the session on the server and clears the device',
      () async {
        final store = MemoryTokenStore(heldSession(1, expiresAt: later));
        final api = await signedInApi(store);

        await api.session.signOut();
        await eventually(() => backend.events.contains('server: logout'));

        expect(await store.read(), isNull);
        expect(backend.events, contains('server: logout'));
        expect(api.session.state, const SignedOut(SignOutReason.userSignedOut));
      },
    );
  });

  group('request IDs and failures', () {
    test('every request carries a fresh UUID v4 request ID', () async {
      final api = await signedInApi(
        MemoryTokenStore(heldSession(1, expiresAt: later)),
      );
      await profileName(api);
      await profileName(api);

      final ids = backend.requests
          .map((r) => r.headers[requestIdHeader] as String)
          .toList();
      expect(ids, everyElement(matches(_uuidV4)));
      expect(ids.toSet(), hasLength(2));
    });

    test('the error envelope becomes a ServerRejection with code, details and request ID', () async {
      backend.overrides['/api/v1/me'] = (_) => reply(
        409,
        failure(
          'ORDER_STATE_CONFLICT',
          details: [
            {'field': 'expectedStatus', 'issue': 'is PREPARING'},
          ],
        ),
      );
      final api = await signedInApi(
        MemoryTokenStore(heldSession(1, expiresAt: later)),
      );

      final outcome = await profileName(api)
          .then<Object>((n) => n, onError: (Object e) => e);

      expect(
        outcome,
        isA<ServerRejection>()
            .having((f) => f.statusCode, 'status', 409)
            .having((f) => f.code, 'code', 'ORDER_STATE_CONFLICT')
            .having((f) => f.details.single.field, 'field', 'expectedStatus')
            .having(
              (f) => f.requestId,
              'requestId',
              '6f1d2c3b-0000-4000-8000-000000000002',
            ),
      );
    });

    test('a proxy error page is an UnexpectedResponse', () async {
      backend.overrides['/api/v1/me'] = (_) => ResponseBody.fromString(
        '<html>Bad gateway</html>',
        502,
        headers: {
          Headers.contentTypeHeader: ['text/html'],
        },
      );
      final api = await signedInApi(
        MemoryTokenStore(heldSession(1, expiresAt: later)),
      );

      await expectLater(
        profileName(api),
        throwsA(
          isA<UnexpectedResponse>().having((f) => f.statusCode, 'status', 502),
        ),
      );
    });

    test(
      'a body outside the contract is an UnexpectedResponse, not a crash',
      () async {
        backend.overrides['/api/v1/me'] = (_) => reply(200, ok({'id': 1}));
        final api = await signedInApi(
          MemoryTokenStore(heldSession(1, expiresAt: later)),
        );

        await expectLater(profileName(api), throwsA(isA<UnexpectedResponse>()));
      },
    );

    test('no connection is NetworkUnavailable', () async {
      backend.overrides['/api/v1/me'] = (o) => throw DioException(
        requestOptions: o,
        type: DioExceptionType.connectionError,
      );
      final api = await signedInApi(
        MemoryTokenStore(heldSession(1, expiresAt: later)),
      );

      await expectLater(profileName(api), throwsA(isA<NetworkUnavailable>()));
    });
  });

  group('session state', () {
    test(
      'a store that cannot be read leaves the app signed out, not restoring',
      () async {
        final api = MobileApi.create(
          config,
          store: _BrokenStore(),
          adapter: backend,
        );

        await api.session.restore();

        expect(api.session.state, const SignedOut());
      },
    );

    test(
      'watch() gives the current state, then the restore that finishes later',
      () async {
        final api = MobileApi.create(
          config,
          store: MemoryTokenStore(heldSession(1, expiresAt: later)),
          adapter: backend,
          now: () => now,
        );
        final seen = <SessionState>[];
        final subscription = api.session.watch().listen(seen.add);

        await api.session.restore();
        await Future<void>.delayed(Duration.zero);
        await api.session.signOut();
        await Future<void>.delayed(Duration.zero);

        expect(seen, [
          const SessionRestoring(),
          isA<SignedIn>(),
          const SignedOut(SignOutReason.userSignedOut),
        ]);
        await subscription.cancel();
      },
    );

    test('a late watcher starts from the current state', () async {
      final api = MobileApi.create(
        config,
        store: MemoryTokenStore(),
        adapter: backend,
      );
      await api.session.restore();

      expect(await api.session.watch().first, const SignedOut());
    });
  });

  group('secure token store', () {
    test('keeps each app\'s session apart and survives a round trip', () async {
      FlutterSecureStorage.setMockInitialValues({});
      final customer = SecureTokenStore(ClientApp.customer);
      final courier = SecureTokenStore(ClientApp.courier);

      await customer.write(heldSession(3, expiresAt: later));

      final read = await customer.read();
      expect(read!.refreshToken, 'refresh-3');
      expect(read.accessTokenExpiresAt, later);
      expect(await courier.read(), isNull);
      await customer.clear();
      expect(await customer.read(), isNull);
    });

    test('an unreadable entry counts as signed out and is removed', () async {
      FlutterSecureStorage.setMockInitialValues({
        'dp.session.customer': 'not json',
      });
      final store = SecureTokenStore(ClientApp.customer);

      expect(await store.read(), isNull);
      FlutterSecureStorage.setMockInitialValues({});
    });
  });

  group('config', () {
    test('requires an origin without a path', () {
      expect(
        () => ApiConfig(
          baseUrl: Uri.parse('https://api.example.com/api/v1'),
          app: ClientApp.customer,
        ),
        throwsArgumentError,
      );
      expect(
        () => ApiConfig(
          baseUrl: Uri.parse('api.example.com'),
          app: ClientApp.customer,
        ),
        throwsArgumentError,
      );
    });
  });
}

/// A keystore that no longer opens (backup restore or OS upgrade on Android).
class _BrokenStore implements TokenStore {
  @override
  Future<StoredSession?> read() =>
      Future.error(StateError('keystore unavailable'));

  @override
  Future<void> write(StoredSession session) async {}

  @override
  Future<void> clear() async {}
}
