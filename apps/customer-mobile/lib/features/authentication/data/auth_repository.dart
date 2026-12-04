import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter/foundation.dart';
import 'package:dp_mobile_core/formatting.dart';

/// Account calls of the customer app. Failures are thrown as [ApiFailure]; the server validates
/// every field (phone format, password policy, codes), the app only normalises digits.
class AuthRepository {
  AuthRepository(this._mobile, this._phoneCountry);

  final MobileApi _mobile;
  final String Function() _phoneCountry;

  Future<SignInResult> signIn({
    required String phone,
    required String password,
  }) => _mobile.session.signIn(
    identifier: normalizePhoneInput(phone),
    phoneCountry: _phoneCountry(),
    password: password,
  );

  /// Creates the account and adopts its CUSTOMER_APP session. Returns the phone verification
  /// the server already sent a code for.
  Future<PhoneChallenge> register({
    required String name,
    required String phone,
    required String password,
  }) async {
    final response = await callApi(
      () => _mobile.api.auth.authRegister(
        body: RegisterCustomerDto(
          phone: normalizePhoneInput(phone),
          phoneCountry: _phoneCountry(),
          password: password,
          displayName: name.trim(),
        ),
      ),
    );
    final data = response.data;
    await _mobile.session.startSession(
      sessionId: data.sessionId,
      accessToken: data.accessToken,
      accessTokenExpiresIn: data.accessTokenExpiresIn,
      refreshToken: data.refreshToken,
    );
    return PhoneChallenge(
      sessionId: data.sessionId,
      challengeId: data.phoneVerificationId,
    );
  }

  /// Sends a new code to the account's phone; returns the challenge to confirm.
  Future<PhoneChallenge> sendPhoneCode() async {
    final session = _mobile.session.state;
    if (session is! SignedIn) throw const SessionEnded();
    final response = await callApi(() => _mobile.api.me.meVerifyPhone());
    return PhoneChallenge(
      sessionId: session.sessionId,
      challengeId: response.data.challengeId,
    );
  }

  Future<void> confirmPhone({
    required String challengeId,
    required String code,
  }) => callApi(
    () => _mobile.api.me.meConfirm(
      challengeId: challengeId,
      body: ConfirmCodeDto(code: toAsciiDigits(code).trim()),
    ),
  );

  /// Always answers with a request ID, whether or not the number is registered.
  Future<String> requestPasswordReset({required String phone}) async =>
      (await callApi(
        () => _mobile.api.auth.authRequestReset(
          body: PasswordResetRequestDto(
            identifier: normalizePhoneInput(phone),
            phoneCountry: _phoneCountry(),
          ),
        ),
      )).data.requestId;

  Future<void> confirmPasswordReset({
    required String requestId,
    required String code,
    required String newPassword,
  }) => callApi(
    () => _mobile.api.auth.authConfirmReset(
      body: PasswordResetConfirmDto(
        requestId: requestId,
        code: toAsciiDigits(code).trim(),
        newPassword: newPassword,
      ),
    ),
  );

  Future<void> signOut() => _mobile.session.signOut();
}

/// A phone verification the server started for one session.
@immutable
class PhoneChallenge {
  const PhoneChallenge({required this.sessionId, required this.challengeId});

  final String sessionId;
  final String challengeId;
}
