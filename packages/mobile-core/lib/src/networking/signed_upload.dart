import 'dart:typed_data';

import 'package:dio/dio.dart';

import '../config/api_config.dart';
import 'api_failure.dart';

/// Sends a file to the signed URL of an upload ticket, which points at the object storage.
///
/// A client of its own: none of the API's interceptors, so the access token never goes there,
/// and no redirect is followed. The URL grants the upload, so it is never logged or kept, and no
/// failure thrown from here carries it.
class SignedUpload {
  /// [adapter] replaces the connection in tests.
  SignedUpload(ApiConfig config, {HttpClientAdapter? adapter})
    : _dio = Dio(
        BaseOptions(
          connectTimeout: config.connectTimeout,
          sendTimeout: const Duration(minutes: 2),
          receiveTimeout: config.receiveTimeout,
          followRedirects: false,
          validateStatus: (status) =>
              status != null && status >= 200 && status < 300,
        ),
      ) {
    if (adapter != null) _dio.httpClientAdapter = adapter;
  }

  final Dio _dio;

  /// Throws [NetworkUnavailable] or [UnexpectedResponse].
  Future<void> put(String url, String contentType, Uint8List bytes) async {
    try {
      await _dio.put<void>(
        url,
        data: Stream.value(bytes),
        options: Options(
          headers: {
            Headers.contentTypeHeader: contentType,
            // The URL is signed for this exact size.
            Headers.contentLengthHeader: bytes.length,
          },
        ),
      );
    } on DioException catch (e) {
      if (e.response == null && e.type != DioExceptionType.unknown) {
        throw const NetworkUnavailable();
      }
      throw UnexpectedResponse(
        statusCode: e.response?.statusCode,
        reason: 'The storage refused the upload',
      );
    } on Object {
      // A malformed URL, for one: the message would quote it.
      throw const UnexpectedResponse(reason: 'The upload could not be sent');
    }
  }
}
