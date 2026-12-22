import 'package:dp_mobile_core/dp_mobile_core.dart';

import '../l10n/app_strings.dart';

/// What to tell the user about a failed call. Screens never show the server's English message.
String failureMessage(Object error, AppStrings strings) {
  final failure = toApiFailure(error);
  return switch (failure) {
    ServerRejection(:final code, :final requestId) =>
      strings.forCode(code) ?? strings.errGeneric(requestId),
    NetworkUnavailable() => strings.errOffline,
    SessionEnded() => strings.errSessionEnded,
    RequestCancelled() => strings.errGeneric(null),
    UnexpectedResponse(:final requestId) => strings.errGeneric(requestId),
  };
}
