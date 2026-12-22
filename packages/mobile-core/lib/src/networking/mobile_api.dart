import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:dp_api_client/dp_api_client.dart';

import '../auth/session_manager.dart';
import '../auth/token_store.dart';
import '../config/api_config.dart';
import 'auth_interceptor.dart';
import 'request_id.dart';

/// The generated API client wired with request IDs and the session (one per app).
///
/// Calls go through [api]; wrap them in `callApi` to get typed [ApiFailure]s.
class MobileApi {
  MobileApi._(this.session, this.api, this.config, this.http);

  factory MobileApi.create(
    ApiConfig config, {
    TokenStore? store,
    HttpClientAdapter? adapter,
    DateTime Function()? now,
  }) {
    final session = SessionManager(
      config: config,
      store: store ?? SecureTokenStore(config.app),
      transport: _transport(config, adapter),
      now: now,
    );
    final dio = _transport(config, adapter);
    dio.interceptors.add(AuthInterceptor(session, dio));
    return MobileApi._(session, DpApi(dio), config, dio);
  }

  final SessionManager session;
  final DpApi api;

  /// The transport under [api], for the few calls that need HTTP details (the branding ETag).
  final Dio http;

  /// Where the API is (also the origin of the realtime connection).
  final ApiConfig config;

  /// Names the app's platform and nothing else; the "signed-in devices" list shows it.
  static String? _userAgent() => kIsWeb
      ? null
      : switch (defaultTargetPlatform) {
          TargetPlatform.android => 'dp-app (Android)',
          TargetPlatform.iOS => 'dp-app (iOS)',
          _ => null,
        };

  static Dio _transport(ApiConfig config, HttpClientAdapter? adapter) {
    var origin = config.baseUrl.toString();
    if (origin.endsWith('/')) origin = origin.substring(0, origin.length - 1);
    final dio = Dio(
      BaseOptions(
        baseUrl: origin,
        connectTimeout: config.connectTimeout,
        receiveTimeout: config.receiveTimeout,
        headers: {'user-agent': ?_userAgent()},
      ),
    );
    if (adapter != null) dio.httpClientAdapter = adapter;
    dio.interceptors.add(RequestIdInterceptor());
    return dio;
  }
}
