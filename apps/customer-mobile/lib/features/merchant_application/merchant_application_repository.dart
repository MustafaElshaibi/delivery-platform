import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/formatting.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/providers.dart';
import '../shop_providers.dart';

/// The account's own store application (T-MERCHANT-009, ADR-0049). The platform team decides;
/// the app sends the application and shows where it stands.
class MerchantApplicationRepository {
  MerchantApplicationRepository(this._mobile);

  final MobileApi _mobile;

  /// Null when the account never applied.
  Future<OwnMerchantApplicationDto?> mine() async {
    try {
      return (await callApi(
        () => _mobile.api.merchantApplications.merchantApplicationsMine(),
      )).data;
    } on ServerRejection catch (e) {
      if (e.code == 'MERCHANT_APPLICATION_NOT_FOUND') return null;
      rethrow;
    }
  }

  Future<List<ApplicationMarketDto>> options() async => (await callApi(
    () => _mobile.api.merchantApplications.merchantApplicationsOptions(),
  )).data.markets;

  /// The same [idempotencyKey] with the same [application] replays the first answer.
  Future<void> apply({
    required MerchantApplicationRequestDto application,
    required String idempotencyKey,
  }) => callApi(
    () => _mobile.api.merchantApplications.merchantApplicationsApply(
      idempotencyKey: idempotencyKey,
      body: application,
    ),
  );

  /// Adds the email the store console signs in with: the password is asked again, then the
  /// server sends a code to the address. Returns the challenge to confirm.
  Future<String> requestEmail({
    required String email,
    required String password,
  }) async {
    await callApi(
      () => _mobile.api.auth.authStepUp(body: StepUpDto(password: password)),
    );
    return (await callApi(
      () => _mobile.api.me.meChangeEmail(
        body: ChangeIdentifierDto(
          value: email.trim(),
          currentPassword: password,
        ),
      ),
    )).data.challengeId;
  }

  Future<void> confirmEmail({
    required String challengeId,
    required String code,
  }) => callApi(
    () => _mobile.api.me.meConfirm(
      challengeId: challengeId,
      body: ConfirmCodeDto(code: toAsciiDigits(code).trim()),
    ),
  );
}

final merchantApplicationRepositoryProvider = Provider(
  (ref) => MerchantApplicationRepository(ref.watch(mobileApiProvider)),
);

/// Another account must never see the last one's application.
void _watchSession(Ref ref) => ref.watch(
  sessionStateProvider.select(
    (s) => switch (s.value) {
      SignedIn(:final sessionId) => sessionId,
      _ => null,
    },
  ),
);

final merchantApplicationProvider =
    FutureProvider.autoDispose<OwnMerchantApplicationDto?>((ref) {
      _watchSession(ref);
      return ref.watch(merchantApplicationRepositoryProvider).mine();
    }, retry: noRetry);

final merchantApplicationOptionsProvider =
    FutureProvider.autoDispose<List<ApplicationMarketDto>>((ref) {
      _watchSession(ref);
      return ref.watch(merchantApplicationRepositoryProvider).options();
    }, retry: noRetry);
