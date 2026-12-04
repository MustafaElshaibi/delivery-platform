import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/formatting.dart';

/// Account calls of the courier app. There is no registration here: couriers apply and are
/// approved by Operations (D-022); the COURIER role, and with it courier-app sign-in, exists
/// only while the courier is approved.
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
