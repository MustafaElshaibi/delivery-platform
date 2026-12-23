/// Shared networking and session layer for the customer and courier apps (ADR-0013).
library;

export 'src/auth/session_manager.dart';
export 'src/auth/token_store.dart';
export 'src/branding/branding.dart';
export 'src/config/api_config.dart';
export 'src/networking/api_failure.dart';
export 'src/networking/auth_interceptor.dart';
export 'src/networking/mobile_api.dart';
export 'src/networking/signed_upload.dart';
export 'src/realtime/realtime_client.dart';
export 'src/storage/value_store.dart';
export 'src/networking/request_id.dart' show newRequestId, requestIdHeader;

/// Cancels a generated API call whose answer is no longer wanted.
export 'package:dio/dio.dart' show CancelToken;
