import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../config/api_config.dart';

/// The tokens of one signed-in session. The refresh token is single use: the server rotates it
/// on every refresh and revokes the whole session when an old one is presented again.
@immutable
class StoredSession {
  const StoredSession({
    required this.sessionId,
    required this.accessToken,
    required this.accessTokenExpiresAt,
    required this.refreshToken,
    this.secondFactorPending = false,
  });

  factory StoredSession.fromJson(Map<String, Object?> json) => StoredSession(
    sessionId: json['sessionId']! as String,
    accessToken: json['accessToken']! as String,
    accessTokenExpiresAt: DateTime.fromMillisecondsSinceEpoch(
      json['accessTokenExpiresAt']! as int,
      isUtc: true,
    ),
    refreshToken: json['refreshToken']! as String,
    secondFactorPending: json['secondFactorPending'] == true,
  );

  final String sessionId;
  final String accessToken;
  final DateTime accessTokenExpiresAt;
  final String refreshToken;

  /// The server still waits for the account's second factor: until then these tokens open the
  /// code screen and nothing else. Kept so an app restart returns there.
  final bool secondFactorPending;

  StoredSession withSecondFactorPending(bool pending) => StoredSession(
    sessionId: sessionId,
    accessToken: accessToken,
    accessTokenExpiresAt: accessTokenExpiresAt,
    refreshToken: refreshToken,
    secondFactorPending: pending,
  );

  Map<String, Object?> toJson() => {
    'sessionId': sessionId,
    'accessToken': accessToken,
    'accessTokenExpiresAt': accessTokenExpiresAt.toUtc().millisecondsSinceEpoch,
    'refreshToken': refreshToken,
    if (secondFactorPending) 'secondFactorPending': true,
  };
}

/// Persists the session. Production uses [SecureTokenStore]; tests use [MemoryTokenStore].
abstract interface class TokenStore {
  Future<StoredSession?> read();
  Future<void> write(StoredSession session);
  Future<void> clear();
}

/// Tokens in the platform keystore (Android Keystore-backed encryption, iOS Keychain), never in
/// shared preferences or files (plan §19.4).
class SecureTokenStore implements TokenStore {
  SecureTokenStore(ClientApp app, {FlutterSecureStorage? storage})
    : _key = 'dp.session.${app.storageName}',
      _storage =
          storage ??
          const FlutterSecureStorage(
            // Readable after the first unlock (background refresh), never restored to another
            // device from a backup.
            iOptions: IOSOptions(
              accessibility: KeychainAccessibility.first_unlock_this_device,
            ),
          );

  final String _key;
  final FlutterSecureStorage _storage;

  @override
  Future<StoredSession?> read() async {
    try {
      final raw = await _storage.read(key: _key);
      if (raw == null) return null;
      return StoredSession.fromJson(jsonDecode(raw) as Map<String, Object?>);
    } on Object {
      // Unreadable: an older format, corrupted data, or a keystore that no longer opens (after
      // a backup restore or an OS upgrade on Android). Treat as signed out.
      try {
        await clear();
      } on Object {
        // Nothing more to do; the next sign-in overwrites the entry.
      }
      return null;
    }
  }

  @override
  Future<void> write(StoredSession session) =>
      _storage.write(key: _key, value: jsonEncode(session.toJson()));

  @override
  Future<void> clear() => _storage.delete(key: _key);
}

/// In-memory store for tests and previews.
class MemoryTokenStore implements TokenStore {
  MemoryTokenStore([this._session]);

  StoredSession? _session;

  @override
  Future<StoredSession?> read() async => _session;

  @override
  Future<void> write(StoredSession session) async => _session = session;

  @override
  Future<void> clear() async => _session = null;
}
