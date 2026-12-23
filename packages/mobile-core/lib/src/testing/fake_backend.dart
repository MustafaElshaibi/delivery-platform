import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';

import '../auth/token_store.dart';

/// A scripted API behind Dio's adapter seam: no network, real Dio pipeline and generated codecs.
///
/// By default it behaves like the real session rules (ADR-0006): one live access token and one
/// live refresh token; a refresh rotates both; presenting an old refresh token revokes the
/// session (reuse detection), so a client that refreshes twice in parallel gets logged out.
class FakeBackend implements HttpClientAdapter {
  FakeBackend({this.refreshDelay = const Duration(milliseconds: 20)});

  final Duration refreshDelay;

  /// Every request as the server received it, in order.
  final requests = <RequestOptions>[];

  /// Shared timeline of server and client events, to assert ordering.
  final events = <String>[];

  int generation = 1;
  bool revoked = false;
  int refreshCalls = 0;

  String get liveAccess => 'access-$generation';
  String get liveRefresh => 'refresh-$generation';

  /// Overrides the default behaviour for one path.
  final overrides = <String, FutureOr<ResponseBody> Function(RequestOptions)>{};

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    requests.add(options);
    final override = overrides[options.path];
    if (override != null) return override(options);
    switch (options.path) {
      case '/api/v1/auth/refresh':
        refreshCalls++;
        await Future<void>.delayed(refreshDelay);
        final presented =
            (jsonDecode(options.data as String) as Map)['refreshToken'];
        if (revoked || presented != liveRefresh) {
          revoked = true; // reuse of an old token revokes the family
          events.add('server: refresh refused');
          return reply(401, failure('INVALID_REFRESH_TOKEN'));
        }
        generation++;
        events.add('server: refreshed to $generation');
        return reply(200, ok(tokens(generation)));
      case '/api/v1/auth/logout':
        events.add('server: logout');
        return reply(200, ok({'status': 'ok'}));
      default:
        final auth = options.headers['Authorization'];
        if (revoked || auth != 'Bearer $liveAccess') {
          events.add('server: 401 ${options.path} ($auth)');
          return reply(401, failure('UNAUTHENTICATED'));
        }
        events.add('server: 200 ${options.path} ($auth)');
        return reply(200, ok(me));
    }
  }

  @override
  void close({bool force = false}) {}
}

ResponseBody reply(
  int status,
  Object body, {
  Map<String, List<String>>? headers,
}) => ResponseBody.fromString(
  jsonEncode(body),
  status,
  headers: {
    Headers.contentTypeHeader: [Headers.jsonContentType],
    ...?headers,
  },
);

Map<String, Object?> ok(Object? data) => {
  'success': true,
  'data': data,
  'meta': {'requestId': '6f1d2c3b-0000-4000-8000-000000000001'},
};

Map<String, Object?> failure(
  String code, {
  List<Map<String, Object?>> details = const [],
}) => {
  'success': false,
  'error': {'code': code, 'message': 'Refused.', 'details': details},
  'meta': {'requestId': '6f1d2c3b-0000-4000-8000-000000000002'},
};

Map<String, Object?> tokens(int n, {String mfa = 'SATISFIED'}) => {
  'accessToken': 'access-$n',
  'accessTokenExpiresIn': 600,
  'refreshToken': 'refresh-$n',
  'sessionId': '0b7c8a52-4d5e-4f60-8a71-000000000001',
  'mfa': mfa,
};

const me = {
  'id': '9a0e5f3c-1b2d-4c3e-8f40-000000000001',
  'displayName': 'Ahmed',
  'phone': '+967771234567',
  'phoneVerified': true,
  'email': null,
  'emailVerified': false,
  'roles': ['CUSTOMER'],
  'mfaEnabled': false,
  'mfaState': 'SATISFIED',
  'mfaRequired': false,
  'permissions': ['orders.own', 'addresses.own'],
};

/// A token store that writes its operations into the backend's timeline.
class RecordingStore implements TokenStore {
  RecordingStore(this.events, [StoredSession? initial])
    : _inner = MemoryTokenStore(initial);

  final List<String> events;
  final MemoryTokenStore _inner;

  @override
  Future<StoredSession?> read() => _inner.read();

  @override
  Future<void> write(StoredSession session) async {
    await Future<void>.delayed(
      const Duration(milliseconds: 5),
    ); // keystores are slow
    events.add('store: wrote ${session.refreshToken}');
    await _inner.write(session);
  }

  @override
  Future<void> clear() async {
    events.add('store: cleared');
    await _inner.clear();
  }
}

/// A session the device already holds, with generation [n] tokens.
StoredSession heldSession(
  int n, {
  required DateTime expiresAt,
  bool secondFactorPending = false,
}) => StoredSession(
  secondFactorPending: secondFactorPending,
  sessionId: '0b7c8a52-4d5e-4f60-8a71-000000000001',
  accessToken: 'access-$n',
  accessTokenExpiresAt: expiresAt,
  refreshToken: 'refresh-$n',
);

/// Waits for a fire-and-forget request (sign-out revocation) to reach the backend.
Future<void> eventually(bool Function() condition) async {
  for (var i = 0; i < 100 && !condition(); i++) {
    await Future<void>.delayed(const Duration(milliseconds: 10));
  }
  if (!condition()) throw StateError('condition not reached');
}
