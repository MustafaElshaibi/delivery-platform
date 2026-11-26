import 'dart:math';

import 'package:dio/dio.dart';

/// Header the API reads and echoes for log correlation (same as the TypeScript client).
const requestIdHeader = 'x-request-id';

/// A random UUID v4 for one request.
String newRequestId([Random? random]) {
  final r = random ?? Random.secure();
  final bytes = List<int>.generate(16, (_) => r.nextInt(256));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  final hex = bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
  return '${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-'
      '${hex.substring(16, 20)}-${hex.substring(20)}';
}

/// Gives every request a request ID unless the caller set one.
class RequestIdInterceptor extends Interceptor {
  @override
  void onRequest(RequestOptions options, RequestInterceptorHandler handler) {
    final has = options.headers.keys.any(
      (k) => k.toLowerCase() == requestIdHeader,
    );
    if (!has) options.headers[requestIdHeader] = newRequestId();
    handler.next(options);
  }
}
