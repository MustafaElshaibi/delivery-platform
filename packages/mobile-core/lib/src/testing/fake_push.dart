import 'dart:async';
import 'dart:convert';

import 'package:dio/dio.dart';

import '../push/local_notices.dart';
import '../push/push_messaging.dart';
import 'fake_backend.dart';

/// A provider without Firebase: hands out [token], records what was asked and lets a test
/// deliver messages.
class FakePushMessaging implements PushMessaging {
  String? token = 'fcm-token-0000000000000001';
  bool allow = true;

  /// Offline: deleting the token fails.
  bool offline = false;
  int permissionRequests = 0;
  int deletions = 0;
  Map<String, Object?>? first;

  final refreshes = StreamController<String>.broadcast();
  final inFront = StreamController<Map<String, Object?>>.broadcast();
  final taps = StreamController<Map<String, Object?>>.broadcast();

  @override
  Future<String?> getToken() async => token;

  @override
  Future<void> deleteToken() async {
    if (offline) throw StateError('offline');
    deletions++;
    token = 'fcm-token-after-deletion-$deletions';
  }

  @override
  Future<bool> requestPermission() async {
    permissionRequests++;
    return allow;
  }

  @override
  Stream<String> get tokenRefreshes => refreshes.stream;
  @override
  Stream<Map<String, Object?>> get foreground => inFront.stream;
  @override
  Stream<Map<String, Object?>> get opened => taps.stream;
  @override
  Future<Map<String, Object?>?> initialMessage() async => first;
}

class FakeNotices implements SystemNotices {
  String? languageCode;
  bool offers = false;
  int cancelled = 0;
  void Function(Map<String, Object?> data)? onTap;

  @override
  Future<void> prepare({
    required String languageCode,
    required bool offers,
    required void Function(Map<String, Object?> data) onTap,
  }) async {
    this.languageCode = languageCode;
    this.offers = offers;
    this.onTap = onTap;
  }

  @override
  Future<void> cancelAll() async => cancelled++;
}

/// The server's `/me/device-tokens`, on a [FakeBackend].
class FakeDeviceTokens {
  FakeDeviceTokens(this.backend) {
    backend.overrides['/api/v1/me/device-tokens'] = (r) {
      calls.add('${r.method} ${_token(r)}');
      return reply(200, ok(device(_token(r))));
    };
    for (final id in [deviceId]) {
      backend.overrides['/api/v1/me/device-tokens/$id'] = (r) {
        final auth = r.headers['Authorization'];
        if (r.method == 'DELETE') {
          calls.add('DELETE $auth');
          return reply(200, ok({'status': 'ok'}));
        }
        calls.add('PUT ${_token(r)}');
        return refreshGone
            ? reply(404, failure('DEVICE_TOKEN_NOT_FOUND'))
            : reply(200, ok(device(_token(r))));
      };
    }
  }

  static const deviceId = '7c1f0a52-4d5e-4f60-8a71-000000000009';

  final FakeBackend backend;

  /// The server no longer has the device a refresh names.
  bool refreshGone = false;

  /// `POST token`, `PUT token` and `DELETE authorization`, in order.
  final calls = <String>[];

  static String _token(RequestOptions r) =>
      (jsonDecode(r.data as String) as Map)['token'] as String;

  static Map<String, Object?> device(String token) => {
    'id': deviceId,
    'app': 'CUSTOMER_APP',
    'platform': 'ANDROID',
    'locale': 'ar',
    'tokenHint': '…${token.substring(token.length - 6)}',
    'lastSeenAt': '2026-12-26T10:00:00.000Z',
  };
}
