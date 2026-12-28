import 'package:dp_api_client/dp_api_client.dart';

import '../formatting/digits.dart';
import '../networking/api_failure.dart';
import '../networking/mobile_api.dart';
import 'second_factor.dart';

/// One place the account is signed in.
class DeviceSession {
  const DeviceSession({
    required this.id,
    required this.app,
    required this.platform,
    required this.lastUsed,
    required this.signedIn,
    required this.current,
  });

  final String id;

  /// The API's client type (`CUSTOMER_APP`, `ADMIN_WEB`...).
  final String app;

  /// Coarse platform name, or null when the session did not tell.
  final String? platform;
  final DateTime lastUsed;
  final DateTime signedIn;
  final bool current;
}

/// The platform named by a user agent, without versions or device models.
String? platformOf(String? userAgent) {
  if (userAgent == null) return null;
  const platforms = {
    'Android': 'Android',
    'iPhone': 'iOS',
    'iPad': 'iOS',
    '(iOS)': 'iOS',
    'Windows': 'Windows',
    'Mac OS X': 'macOS',
    'Macintosh': 'macOS',
    'CrOS': 'ChromeOS',
    'Linux': 'Linux',
  };
  for (final entry in platforms.entries) {
    if (userAgent.contains(entry.key)) return entry.value;
  }
  return null;
}

/// Calls of the account security screen. Failures are thrown as [ApiFailure]. Passwords are
/// passed straight to the request and kept nowhere.
class SecurityRepository {
  SecurityRepository(this._mobile);

  final MobileApi _mobile;

  Future<void> changePassword({
    required String currentPassword,
    required String newPassword,
  }) => callApi(
    () => _mobile.api.me.meChangePassword(
      body: ChangePasswordDto(
        currentPassword: currentPassword,
        newPassword: newPassword,
      ),
    ),
  );

  /// The account itself: name, phone, email and whether each was confirmed.
  Future<MeDto> me() async =>
      (await callApi(() => _mobile.api.me.meProfile())).data;

  Future<void> rename(String name) => callApi(
    () => _mobile.api.me.meUpdate(
      body: UpdateProfileDto(displayName: name.trim()),
    ),
  );

  /// Sends a code to the email address the account already has. Returns what [confirmCode] needs.
  Future<String> verifyEmail() async =>
      (await callApi(() => _mobile.api.me.meVerifyEmail())).data.challengeId;

  /// Sends a code to a new phone number or email. Nothing changes until [confirmCode].
  Future<String> changePhone(
    String phone, {
    required String country,
    required String password,
  }) async => (await callApi(
    () => _mobile.api.me.meChangePhone(
      body: ChangeIdentifierDto(
        value: normalizePhoneInput(phone),
        phoneCountry: country,
        currentPassword: password,
      ),
    ),
  )).data.challengeId;

  Future<String> changeEmail(String email, {required String password}) async =>
      (await callApi(
        () => _mobile.api.me.meChangeEmail(
          body: ChangeIdentifierDto(
            value: email.trim(),
            currentPassword: password,
          ),
        ),
      )).data.challengeId;

  Future<void> confirmCode(String challengeId, String code) => callApi(
    () => _mobile.api.me.meConfirm(
      challengeId: challengeId,
      body: ConfirmCodeDto(code: toAsciiDigits(code).trim()),
    ),
  );

  Future<List<DeviceSession>> sessions() async {
    final response = await callApi(() => _mobile.api.me.meSessions());
    return [
      for (final s in response.data)
        DeviceSession(
          id: s.id,
          app: s.clientType.toJson(),
          platform: platformOf(s.userAgent),
          lastUsed: s.lastRefreshedAt,
          signedIn: s.createdAt,
          current: s.current,
        ),
    ];
  }

  Future<void> end(String sessionId) =>
      callApi(() => _mobile.api.me.meRevokeSession(sessionId: sessionId));

  /// Proves identity again: the password, or for an account with a second factor a code from
  /// the authenticator (six digits) or a recovery code.
  Future<void> confirmIdentity(String proof, {required bool withPassword}) {
    final text = proof.trim();
    return callApi(
      () => _mobile.api.auth.authStepUp(
        body: withPassword
            ? StepUpDto(password: proof)
            : RegExp(r'^\d{6}$').hasMatch(text)
            ? StepUpDto(code: text)
            : StepUpDto(
                recoveryCode:
                    parseSecondFactor(text, recovery: true)?.recoveryCode ??
                    text,
              ),
      ),
    );
  }

  /// Every session but the present one.
  Future<void> endOthers() async {
    for (final session in await sessions()) {
      if (!session.current) await end(session.id);
    }
  }
}
