import 'dart:async';

import 'package:dio/dio.dart';
import 'package:dp_api_client/dp_api_client.dart';
import 'package:flutter/foundation.dart';

import '../config/api_config.dart';
import '../networking/api_failure.dart';
import 'token_store.dart';

/// Where the session stands. Routing redirects on this (T-MOBILE-002).
@immutable
sealed class SessionState {
  const SessionState();
}

/// Stored credentials have not been read yet (app start).
final class SessionRestoring extends SessionState {
  const SessionRestoring();
}

final class SignedIn extends SessionState {
  const SignedIn(this.sessionId);
  final String sessionId;

  @override
  bool operator ==(Object other) =>
      other is SignedIn && other.sessionId == sessionId;
  @override
  int get hashCode => sessionId.hashCode;
}

enum SignOutReason {
  /// Nothing stored at start.
  none,

  /// The user signed out on this device.
  userSignedOut,

  /// The server refused the session (refresh rejected, revoked elsewhere, reuse detected).
  sessionEnded,
}

final class SignedOut extends SessionState {
  const SignedOut([this.reason = SignOutReason.none]);
  final SignOutReason reason;

  @override
  bool operator ==(Object other) =>
      other is SignedOut && other.reason == reason;
  @override
  int get hashCode => reason.hashCode;
}

/// Outcome of a password sign-in that the server accepted. Rejections are thrown as
/// [ApiFailure] (for example [ServerRejection] with `INVALID_CREDENTIALS`).
@immutable
sealed class SignInResult {
  const SignInResult();
}

final class SignInSucceeded extends SignInResult {
  const SignInSucceeded(this.sessionId);
  final String sessionId;
}

/// The account needs a second factor. Only staff accounts have one, and they use the admin
/// console, so the mobile apps keep no partial session and say so.
final class SignInNeedsMfa extends SignInResult {
  const SignInNeedsMfa();
}

/// Owns the session of one app: sign-in, sign-out, and the single-flight token refresh.
///
/// Refresh tokens are single use and the server revokes the whole session when an old one is
/// presented again (ADR-0006), so at most one refresh is ever in flight; every caller waits on
/// it. A refused refresh ends the session and is never retried. The rotated tokens are stored
/// before any waiting request is released.
class SessionManager {
  SessionManager({
    required this._config,
    required this._store,
    required Dio transport,
    DateTime Function()? now,
    this.expirySkew = const Duration(seconds: 30),
  }) : _api = DpApi(transport),
       _now = now ?? DateTime.now;

  final ApiConfig _config;
  final TokenStore _store;

  /// Uses a transport without the auth interceptor: login, refresh and logout never trigger a
  /// refresh themselves.
  final DpApi _api;
  final DateTime Function() _now;

  /// Refresh this long before the access token expires, to absorb clock drift and latency.
  final Duration expirySkew;

  final _changes = StreamController<SessionState>.broadcast();
  SessionState _state = const SessionRestoring();
  StoredSession? _session;
  Future<StoredSession>? _refreshing;

  SessionState get state => _state;
  Stream<SessionState> get changes => _changes.stream;

  /// The current state, then every change. It subscribes before reading the current state,
  /// so a change in between (for example [restore] finishing) is never lost. Routing and the
  /// app shells use this.
  Stream<SessionState> watch() {
    StreamSubscription<SessionState>? subscription;
    late final StreamController<SessionState> controller;
    controller = StreamController<SessionState>(
      onListen: () {
        subscription = _changes.stream.listen(
          controller.add,
          onError: controller.addError,
        );
        controller.add(_state);
      },
      onCancel: () => subscription?.cancel(),
    );
    return controller.stream;
  }

  /// The access token currently held, without refreshing.
  String? get currentAccessToken => _session?.accessToken;

  /// Reads stored credentials at app start.
  /// Never throws: a store that cannot be read leaves the app signed out, not stuck restoring.
  Future<void> restore() async {
    try {
      _session = await _store.read();
    } on Object {
      _session = null;
    }
    _set(_session == null ? const SignedOut() : SignedIn(_session!.sessionId));
  }

  /// Signs in with phone and password for this app's client type.
  Future<SignInResult> signIn({
    required String identifier,
    required String password,
    String? phoneCountry,
  }) async {
    final response = await callApi(
      () => _api.auth.authLogin(
        body: LoginDto(
          identifier: identifier,
          password: password,
          phoneCountry: phoneCountry,
          clientType: _config.app.loginClientType,
        ),
      ),
    );
    final tokens = response.data;
    if (tokens.mfa != TokensResponseDtoMfa.satisfied) {
      unawaited(_revoke(tokens.accessToken));
      return const SignInNeedsMfa();
    }
    await startSession(
      sessionId: tokens.sessionId,
      accessToken: tokens.accessToken,
      accessTokenExpiresIn: tokens.accessTokenExpiresIn,
      refreshToken: tokens.refreshToken,
    );
    return SignInSucceeded(tokens.sessionId);
  }

  /// Adopts tokens the server issued (sign-in, or registration in T-MOBILE-002).
  Future<void> startSession({
    required String sessionId,
    required String accessToken,
    required num accessTokenExpiresIn,
    required String refreshToken,
  }) async {
    final session = StoredSession(
      sessionId: sessionId,
      accessToken: accessToken,
      accessTokenExpiresAt: _expiry(accessTokenExpiresIn),
      refreshToken: refreshToken,
    );
    await _store.write(session);
    _session = session;
    _set(SignedIn(sessionId));
  }

  /// An access token that is not about to expire, refreshing first when needed; null when
  /// signed out.
  Future<String?> validAccessToken() async {
    final session = _session;
    if (session == null) return null;
    if (_now().isBefore(session.accessTokenExpiresAt.subtract(expirySkew))) {
      return session.accessToken;
    }
    return (await refresh()).accessToken;
  }

  /// Rotates the tokens. Concurrent callers share one request.
  ///
  /// Throws [SessionEnded] when the server refuses the refresh (the session is cleared), or
  /// another [ApiFailure] (offline, server error) while keeping the session for a later try.
  Future<StoredSession> refresh() =>
      _refreshing ??= _refresh().whenComplete(() => _refreshing = null);

  Future<StoredSession> _refresh() async {
    final current = _session;
    if (current == null) throw const SessionEnded();
    final TokensResponseDto tokens;
    try {
      tokens = (await _api.auth.authRefresh(
        body: RefreshDto(refreshToken: current.refreshToken),
      )).data;
    } catch (error) {
      final failure = toApiFailure(error);
      if (failure is ServerRejection && failure.statusCode == 401) {
        await _end(SignOutReason.sessionEnded);
        throw SessionEnded(requestId: failure.requestId);
      }
      throw failure;
    }
    final next = StoredSession(
      sessionId: tokens.sessionId,
      accessToken: tokens.accessToken,
      accessTokenExpiresAt: _expiry(tokens.accessTokenExpiresIn),
      refreshToken: tokens.refreshToken,
    );
    // Persist first: if the app dies after this point, the stored refresh token is the live one.
    await _store.write(next);
    _session = next;
    return next;
  }

  /// Signs out on this device and revokes the session on the server (best effort: signing out
  /// never waits on the network).
  Future<void> signOut() async {
    await _settleRefresh();
    final session = _session;
    await _end(SignOutReason.userSignedOut);
    if (session != null) unawaited(_revoke(session.accessToken));
  }

  /// Ends the session because the server refused a fresh access token.
  Future<void> expire() async {
    await _settleRefresh();
    if (_session != null) await _end(SignOutReason.sessionEnded);
  }

  Future<void> dispose() => _changes.close();

  Future<void> _settleRefresh() async {
    final pending = _refreshing;
    if (pending == null) return;
    try {
      await pending;
    } on Object {
      // The refresh outcome is handled by its own callers.
    }
  }

  Future<void> _end(SignOutReason reason) async {
    _session = null;
    await _store.clear();
    _set(SignedOut(reason));
  }

  Future<void> _revoke(String accessToken) async {
    try {
      await _api.auth.authLogout(
        options: Options(headers: {'Authorization': 'Bearer $accessToken'}),
      );
    } on Object {
      // Best effort; the refresh token expires on its own.
    }
  }

  DateTime _expiry(num seconds) =>
      _now().toUtc().add(Duration(milliseconds: (seconds * 1000).round()));

  void _set(SessionState next) {
    if (next == _state) return;
    _state = next;
    _changes.add(next);
  }
}
