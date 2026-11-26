import 'package:dp_api_client/dp_api_client.dart';
import 'package:flutter/foundation.dart';

/// The application a session belongs to (DC-002). Bound at sign-in by the server, which checks
/// the account may use it; a session never widens to another application.
enum ClientApp {
  customer(LoginDtoClientType.customerApp, 'customer'),
  courier(LoginDtoClientType.courierApp, 'courier');

  const ClientApp(this.loginClientType, this.storageName);

  final LoginDtoClientType loginClientType;

  /// Namespaces stored credentials, so two apps on one device never share a session.
  final String storageName;
}

/// Where and how an app talks to the API.
@immutable
class ApiConfig {
  ApiConfig({
    required this.baseUrl,
    required this.app,
    this.connectTimeout = const Duration(seconds: 10),
    this.receiveTimeout = const Duration(seconds: 20),
  }) {
    if (!baseUrl.hasScheme || baseUrl.host.isEmpty) {
      throw ArgumentError.value(baseUrl, 'baseUrl', 'must be an absolute URL');
    }
    if (baseUrl.path.isNotEmpty && baseUrl.path != '/') {
      // Generated operations carry the full /api/v1/... path.
      throw ArgumentError.value(
        baseUrl,
        'baseUrl',
        'must be an origin without a path',
      );
    }
  }

  /// Reads `--dart-define=API_BASE_URL=https://api.example.com`. Release builds require an
  /// explicit HTTPS origin; debug builds fall back to a local API.
  factory ApiConfig.fromEnvironment(ClientApp app) {
    const configured = String.fromEnvironment('API_BASE_URL');
    if (configured.isEmpty && kReleaseMode) {
      throw StateError(
        'API_BASE_URL is required in release builds (--dart-define).',
      );
    }
    final url = Uri.parse(
      configured.isEmpty ? 'http://localhost:3000' : configured,
    );
    if (kReleaseMode && url.scheme != 'https') {
      throw StateError('API_BASE_URL must use HTTPS in release builds.');
    }
    return ApiConfig(baseUrl: url, app: app);
  }

  /// API origin, for example `https://api.example.com` (no `/api/v1`).
  final Uri baseUrl;
  final ClientApp app;
  final Duration connectTimeout;
  final Duration receiveTimeout;
}
