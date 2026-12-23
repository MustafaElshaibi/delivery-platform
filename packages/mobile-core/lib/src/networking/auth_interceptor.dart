import 'package:dio/dio.dart';

import '../auth/session_manager.dart';
import 'api_failure.dart';

/// Adds the bearer token to authenticated operations and recovers from an expired one.
///
/// - Public operations (the generated client marks them with an empty `openapi.security`) get
///   no token and never trigger a refresh, so a wrong password stays a plain 401.
/// - A 401 on an authenticated request refreshes once (shared with every concurrent request,
///   see [SessionManager.refresh]) and retries once with the new token. A request that fails
///   with 401 again ends the session; there is no refresh loop.
/// - `INVALID_CREDENTIALS` is the exception: it refuses the password sent, not the token.
/// - 403 `MFA_REQUIRED` with a factor to verify turns the session into
///   [SecondFactorRequired]; the call still fails.
class AuthInterceptor extends Interceptor {
  AuthInterceptor(this._session, this._dio);

  final SessionManager _session;

  /// The same client, to replay a request through every interceptor.
  final Dio _dio;

  static const _sentToken = 'dp.auth.sentToken';
  static const _retried = 'dp.auth.retried';
  static const _sentSession = 'dp.auth.sessionId';

  static bool isPublic(RequestOptions options) {
    final security = options.extra['openapi.security'];
    return security is List && security.isEmpty;
  }

  @override
  Future<void> onRequest(
    RequestOptions options,
    RequestInterceptorHandler handler,
  ) async {
    if (isPublic(options)) return handler.next(options);
    final String? token;
    try {
      token = await _session.validAccessToken();
    } catch (error) {
      return handler.reject(_wrap(options, toApiFailure(error)));
    }
    if (token == null) {
      return handler.reject(_wrap(options, const SessionEnded()));
    }
    options.headers['Authorization'] = 'Bearer $token';
    options.extra[_sentToken] = token;
    options.extra[_sentSession] = _session.currentSessionId;
    handler.next(options);
  }

  @override
  Future<void> onError(
    DioException err,
    ErrorInterceptorHandler handler,
  ) async {
    final options = err.requestOptions;
    final response = err.response;
    final sessionId = options.extra[_sentSession];
    if (response != null && sessionId is String && _needsFactor(response)) {
      await _session.requireSecondFactor(sessionId);
    }
    if (response?.statusCode != 401 || isPublic(options)) {
      return handler.next(err);
    }
    // A wrong current password is a 401 too: the session is fine, and replaying the request
    // would count a second failed attempt.
    if (rejectionFrom(response!)?.code == 'INVALID_CREDENTIALS') {
      return handler.next(err);
    }
    if (options.extra[_retried] == true) {
      // A token the server just issued was refused: the session is gone.
      await _session.expire();
      return handler.reject(_wrap(options, const SessionEnded(), err.response));
    }

    final String token;
    try {
      final sent = options.extra[_sentToken];
      final current = _session.currentAccessToken;
      // Another request already rotated the tokens while this one was in flight.
      token = (current != null && current != sent)
          ? current
          : (await _session.refresh()).accessToken;
    } catch (error) {
      return handler.reject(_wrap(options, toApiFailure(error), err.response));
    }

    final retry = options.copyWith(
      headers: {...options.headers, 'Authorization': 'Bearer $token'},
      extra: {...options.extra, _retried: true, _sentToken: token},
    );
    try {
      handler.resolve(await _dio.fetch<dynamic>(retry));
    } on DioException catch (error) {
      handler.reject(error);
    }
  }

  static bool _needsFactor(Response<dynamic> response) {
    if (response.statusCode != 403) return false;
    final rejection = rejectionFrom(response);
    return rejection?.code == 'MFA_REQUIRED' &&
        rejection!.details.any(
          (d) => d.field == 'mfa' && d.issue == 'PENDING_VERIFICATION',
        );
  }

  static DioException _wrap(
    RequestOptions options,
    ApiFailure failure, [
    Response<dynamic>? response,
  ]) =>
      DioException(requestOptions: options, response: response, error: failure);
}
