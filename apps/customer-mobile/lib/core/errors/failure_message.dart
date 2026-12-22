import 'package:dp_mobile_core/dp_mobile_core.dart';

import '../l10n/app_strings.dart';

/// What to tell the user about a failed call. Screens never show the server's English message.
String failureMessage(Object error, AppStrings strings) {
  final failure = toApiFailure(error);
  return switch (failure) {
    // A cash limit: paying online is mentioned only when the server says the market allows it.
    ServerRejection(:final code, :final details)
        when (code == 'CASH_ORDER_VALUE_LIMIT' ||
                code == 'CASH_ORDER_FREQUENCY_LIMIT') &&
            details.any(
              (d) => d.field == 'alternative' && d.issue == 'ONLINE',
            ) =>
      '${strings.forCode(code)} ${strings.payOnlineInstead}',
    ServerRejection(:final code, :final requestId) =>
      strings.forCode(code) ?? strings.errGeneric(requestId),
    NetworkUnavailable() => strings.errOffline,
    SessionEnded() => strings.errSessionEnded,
    RequestCancelled() => strings.errGeneric(null),
    UnexpectedResponse(:final requestId) => strings.errGeneric(requestId),
  };
}
