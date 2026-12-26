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

/// Signed in with the password, and the account's second factor is still to be given (at
/// sign-in, or because the account enrolled elsewhere while this session was running). The app
/// shows the code screen and nothing else.
final class SecondFactorRequired extends SessionState {
  const SecondFactorRequired(this.sessionId);
  final String sessionId;

  @override
  bool operator ==(Object other) =>
      other is SecondFactorRequired && other.sessionId == sessionId;
  @override
  int get hashCode => Object.hash(SecondFactorRequired, sessionId);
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

/// The password was right and the account's second factor is asked next
/// ([SecondFactorRequired]).
final class SignInNeedsSecondFactor extends SignInResult {
  const SignInNeedsSecondFactor(this.sessionId);
  final String sessionId;
}

/// The account must first enrol a second factor, which the mobile apps do not do. Only platform
/// staff can be in this position, and they use the admin console, so no partial session is kept.
final class SignInNeedsMfa extends SignInResult {
  const SignInNeedsMfa();
}

/// The API with the credentials of a session that is being signed out.
typedef SessionCall = ({DpApi api, Options options});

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

  /// Run at sign-out, in the background, while the server still accepts the session (push
  /// revokes this device there). A failure is ignored and nothing waits for it.
  Future<void> Function(SessionCall call)? beforeLogout;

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

  String? get currentSessionId => _session?.sessionId;

  /// Reads stored credentials at app start.
  /// Never throws: a store that cannot be read leaves the app signed out, not stuck restoring.
  Future<void> restore() async {
    try {
      _session = await _store.read();
    } on Object {
      _session = null;
    }
    _set(_session == null ? const SignedOut() : _stateOf(_session!));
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
    final pending = tokens.mfa == TokensResponseDtoMfa.pendingVerification;
    if (!pending && tokens.mfa != TokensResponseDtoMfa.satisfied) {
      unawaited(_revoke(tokens.accessToken));
      return const SignInNeedsMfa();
    }
    await startSession(
      sessionId: tokens.sessionId,
      accessToken: tokens.accessToken,
      accessTokenExpiresIn: tokens.accessTokenExpiresIn,
      refreshToken: tokens.refreshToken,
      secondFactorPending: pending,
    );
    return pending
        ? SignInNeedsSecondFactor(tokens.sessionId)
        : SignInSucceeded(tokens.sessionId);
  }

  /// Adopts tokens the server issued (sign-in, or registration in T-MOBILE-002).
  Future<void> startSession({
    required String sessionId,
    required String accessToken,
    required num accessTokenExpiresIn,
    required String refreshToken,
    bool secondFactorPending = false,
  }) async {
    final session = StoredSession(
      sessionId: sessionId,
      accessToken: accessToken,
      accessTokenExpiresAt: _expiry(accessTokenExpiresIn),
      refreshToken: refreshToken,
      secondFactorPending: secondFactorPending,
    );
    await _store.write(session);
    _session = session;
    _set(_stateOf(session));
  }

  /// The server refused a call of this session until the second factor is given.
  Future<void> requireSecondFactor(String sessionId) =>
      _markSecondFactor(sessionId, pending: true);

  /// The server accepted the second factor of this session.
  Future<void> secondFactorVerified(String sessionId) =>
      _markSecondFactor(sessionId, pending: false);

  Future<void> _markSecondFactor(
    String sessionId, {
    required bool pending,
  }) async {
    // A refresh in flight writes the tokens: change the session it leaves behind.
    await _settleRefresh();
    final current = _session;
    if (current == null ||
        current.sessionId != sessionId ||
        current.secondFactorPending == pending) {
      return;
    }
    final next = current.withSecondFactorPending(pending);
    _session = next;
    await _store.write(next);
    if (identical(_session, next)) _set(_stateOf(next));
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
      secondFactorPending: switch (tokens.mfa) {
        TokensResponseDtoMfa.pendingVerification => true,
        TokensResponseDtoMfa.satisfied => false,
        _ => current.secondFactorPending,
      },
    );
    // Persist first: if the app dies after this point, the stored refresh token is the live one.
    await _store.write(next);
    _session = next;
    _set(_stateOf(next));
    return next;
  }

  /// Signs out on this device and revokes the session on the server (best effort: signing out
  /// never waits on the network).
  Future<void> signOut() async {
    await _settleRefresh();
    final session = _session;
    await _end(SignOutReason.userSignedOut);
    if (session != null) unawaited(_closeOnServer(session));
  }

  Future<void> _closeOnServer(StoredSession session) async {
    final before = beforeLogout;
    var accessToken = session.accessToken;
    if (before != null) {
      try {
        // An expired access token would revoke nothing: get a last one, stored nowhere.
        if (!_now().isBefore(
          session.accessTokenExpiresAt.subtract(expirySkew),
        )) {
          accessToken = (await _api.auth.authRefresh(
            body: RefreshDto(refreshToken: session.refreshToken),
          )).data.accessToken;
        }
        await before((
          api: _api,
          options: Options(headers: {'Authorization': 'Bearer $accessToken'}),
        ));
      } on Object {
        // Best effort: the server also revokes the device when the session ends.
      }
    }
    await _revoke(accessToken);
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

  static SessionState _stateOf(StoredSession session) =>
      session.secondFactorPending
      ? SecondFactorRequired(session.sessionId)
      : SignedIn(session.sessionId);

  DateTime _expiry(num seconds) =>
      _now().toUtc().add(Duration(milliseconds: (seconds * 1000).round()));

  void _set(SessionState next) {
    if (next == _state) return;
    _state = next;
    _changes.add(next);
  }
}
