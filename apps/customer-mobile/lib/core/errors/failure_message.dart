import 'package:dp_mobile_core/dp_mobile_core.dart';

import '../l10n/app_strings.dart';

/// What to tell the user about a failed call. Screens never show the server's English message.
String failureMessage(Object error, AppStrings strings) {
  final failure = toApiFailure(error);
  return switch (failure) {
    // The server names the refused line, so the customer knows which one to remove.
    ServerRejection(code: 'PRESCRIPTION_REQUIRED', :final details)
        when details.isNotEmpty =>
      '${details.first.issue}: ${strings.prescriptionNotSold}',
    ServerRejection(:final code, :final requestId) =>
      strings.forCode(code) ?? strings.errGeneric(requestId),
    NetworkUnavailable() => strings.errOffline,
    SessionEnded() => strings.errSessionEnded,
    RequestCancelled() => strings.errGeneric(null),
    UnexpectedResponse(:final requestId) => strings.errGeneric(requestId),
  };
}
