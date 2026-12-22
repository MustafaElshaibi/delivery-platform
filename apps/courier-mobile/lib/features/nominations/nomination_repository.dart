import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/providers.dart';

typedef Nomination = MyCourierNominationDto;

/// Merchants' courier nominations for the signed-in person (T-DELIVERY-011, D-022). The API
/// matches them by the account's verified phone.
class NominationRepository {
  NominationRepository(this._mobile);

  final MobileApi _mobile;

  Future<List<Nomination>> mine() async =>
      (await callApi(() => _mobile.api.couriers.courierNominationsMine())).data;

  Future<void> accept(String nominationId) => callApi(
    () => _mobile.api.couriers.courierNominationsAccept(
      nominationId: nominationId,
    ),
  );

  Future<void> decline(String nominationId) => callApi(
    () => _mobile.api.couriers.courierNominationsDecline(
      nominationId: nominationId,
    ),
  );
}

final nominationRepositoryProvider = Provider(
  (ref) => NominationRepository(ref.watch(mobileApiProvider)),
);

final nominationsProvider = FutureProvider.autoDispose<List<Nomination>>(
  (ref) => ref.read(nominationRepositoryProvider).mine(),
  retry: (_, _) => null,
);
