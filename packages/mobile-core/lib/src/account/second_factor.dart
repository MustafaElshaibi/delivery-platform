import 'package:dp_api_client/dp_api_client.dart';

import '../auth/session_manager.dart';
import '../formatting/digits.dart';
import '../networking/api_failure.dart';
import '../networking/mobile_api.dart';

/// What the user typed at the second step: an authenticator code or a recovery code. Null when
/// it has neither shape, so nothing is sent (and no attempt is spent). Never log it.
MfaVerifyDto? parseSecondFactor(String input, {required bool recovery}) {
  final value = toAsciiDigits(input).replaceAll(RegExp(r'[\s-]'), '');
  if (!recovery) {
    return RegExp(r'^\d{6}$').hasMatch(value)
        ? MfaVerifyDto(code: value)
        : null;
  }
  final hex = value.toLowerCase();
  // Seven groups of four, or two of five for a code issued before D-117.
  final group = switch (hex.length) {
    28 => 4,
    10 => 5,
    _ => 0,
  };
  if (group == 0 || !RegExp(r'^[0-9a-f]+$').hasMatch(hex)) return null;
  return MfaVerifyDto(
    recoveryCode: [
      for (var i = 0; i < hex.length; i += group) hex.substring(i, i + group),
    ].join('-'),
  );
}

/// Completes the second step of the current session (`POST /auth/mfa/verify`). Refusals are
/// thrown as [ApiFailure]; on success the session is [SignedIn].
Future<void> verifySecondFactor(MobileApi mobile, MfaVerifyDto factor) async {
  final state = mobile.session.state;
  if (state is! SecondFactorRequired) return;
  try {
    await callApi(() => mobile.api.auth.authVerifyMfa(body: factor));
  } on ServerRejection catch (refusal) {
    // The session needs no verification (any more): carry on.
    if (refusal.code != 'MFA_NOT_PENDING') rethrow;
  }
  await mobile.session.secondFactorVerified(state.sessionId);
}
