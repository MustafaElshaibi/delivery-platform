import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';

import 'request_id.dart';

/// Every way an API call can fail, as the UI needs to tell them apart (plan §19.4: loading,
/// empty, error and offline states are explicit). Screens switch over this sealed type instead
/// of inspecting Dio errors.
@immutable
sealed class ApiFailure implements Exception {
  const ApiFailure({this.requestId});

  /// The request ID to quote to support, when the request reached the server.
  final String? requestId;
}

/// The server refused the request with the standard error envelope (ADR-0004).
final class ServerRejection extends ApiFailure {
  const ServerRejection({
    required this.statusCode,
    required this.code,
    required this.message,
    this.details = const [],
    super.requestId,
  });

  final int statusCode;

  /// Stable machine-readable code, for example `ORDER_STATE_CONFLICT`. Screens map codes to
  /// messages; [message] is English and for logs only.
  final String code;
  final String message;
  final List<FieldIssue> details;

  @override
  String toString() => 'ServerRejection($statusCode $code)';
}

@immutable
class FieldIssue {
  const FieldIssue({this.field, required this.issue});
  final String? field;
  final String issue;
}

/// The session is over (refresh refused, revoked or signed out). The app shows sign-in.
final class SessionEnded extends ApiFailure {
  const SessionEnded({super.requestId});

  @override
  String toString() => 'SessionEnded';
}

/// No connection or a timeout. After the connection returns, screens refetch from REST.
final class NetworkUnavailable extends ApiFailure {
  const NetworkUnavailable();

  @override
  String toString() => 'NetworkUnavailable';
}

/// The caller cancelled the request.
final class RequestCancelled extends ApiFailure {
  const RequestCancelled();
}

/// A response outside the contract: not the error envelope, or a body that does not decode.
final class UnexpectedResponse extends ApiFailure {
  const UnexpectedResponse({
    this.statusCode,
    required this.reason,
    super.requestId,
  });

  final int? statusCode;
  final String reason;

  @override
  String toString() => 'UnexpectedResponse($statusCode, $reason)';
}

/// Maps anything a generated client call can throw to an [ApiFailure].
ApiFailure toApiFailure(Object error) {
  if (error is ApiFailure) return error;
  if (error is DioException) return _fromDio(error);
  if (error is ArgumentError ||
      error is TypeError ||
      error is FormatException) {
    // Generated codecs throw these when a body does not match the contract.
    return UnexpectedResponse(
      reason: 'Response does not match the contract: $error',
    );
  }
  return UnexpectedResponse(reason: error.toString());
}

/// Runs a generated client call and rethrows any failure as an [ApiFailure].
Future<T> callApi<T>(Future<T> Function() call) async {
  try {
    return await call();
  } catch (error) {
    throw toApiFailure(error);
  }
}

ApiFailure _fromDio(DioException e) {
  final inner = e.error;
  if (inner is ApiFailure) return inner;
  switch (e.type) {
    case DioExceptionType.connectionTimeout:
    case DioExceptionType.sendTimeout:
    case DioExceptionType.receiveTimeout:
    case DioExceptionType.transformTimeout:
    case DioExceptionType.connectionError:
      return const NetworkUnavailable();
    case DioExceptionType.cancel:
      return const RequestCancelled();
    case DioExceptionType.badCertificate:
      return const UnexpectedResponse(reason: 'TLS certificate rejected');
    case DioExceptionType.badResponse:
    case DioExceptionType.unknown:
      final response = e.response;
      if (response == null) {
        return UnexpectedResponse(reason: e.message ?? e.type.name);
      }
      return rejectionFrom(response) ??
          UnexpectedResponse(
            statusCode: response.statusCode,
            reason: 'Response is not the error envelope',
            requestId: response.headers.value(requestIdHeader),
          );
  }
}

/// Reads the standard error envelope, or null when the body is something else.
ServerRejection? rejectionFrom(Response<dynamic> response) {
  final body = response.data;
  if (body is! Map || body['success'] != false) return null;
  final error = body['error'];
  if (error is! Map || error['code'] is! String) return null;
  final meta = body['meta'];
  final details = error['details'];
  return ServerRejection(
    statusCode: response.statusCode ?? 0,
    code: error['code'] as String,
    message: error['message'] is String ? error['message'] as String : '',
    details: [
      if (details is List)
        for (final d in details)
          if (d is Map && d['issue'] is String)
            FieldIssue(
              field: d['field'] is String ? d['field'] as String : null,
              issue: d['issue'] as String,
            ),
    ],
    requestId: (meta is Map && meta['requestId'] is String)
        ? meta['requestId'] as String
        : response.headers.value(requestIdHeader),
  );
}
