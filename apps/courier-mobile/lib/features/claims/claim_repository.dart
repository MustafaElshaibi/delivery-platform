import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/providers.dart';

/// Reports of wrong or missing items about my deliveries (T-PAYMENT-009). The server sends the
/// items only: no amounts and nothing about the customer.
class ClaimRepository {
  ClaimRepository(this._mobile);

  final MobileApi _mobile;

  Future<List<CourierClaimDto>> list() async =>
      (await callApi(() => _mobile.api.couriers.courierClaimsList(limit: 50)))
          .data;

  Future<void> answer(
    String claimId,
    ClaimAnswerInputDtoResponse response,
    String? note,
  ) => callApi(
    () => _mobile.api.couriers.courierClaimsAnswer(
      claimId: claimId,
      body: ClaimAnswerInputDto(response: response, note: note),
    ),
  );
}

final claimRepositoryProvider = Provider(
  (ref) => ClaimRepository(ref.watch(mobileApiProvider)),
);

final claimsProvider = FutureProvider.autoDispose<List<CourierClaimDto>>(
  (ref) => ref.watch(claimRepositoryProvider).list(),
  // The person retries: a background retry would only keep a spinner up.
  retry: (_, _) => null,
);
