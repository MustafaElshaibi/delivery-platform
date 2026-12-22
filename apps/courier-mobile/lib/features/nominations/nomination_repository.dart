import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/providers.dart';

typedef Nomination = MyCourierNominationDto;

/// Store nominations for the signed-in courier (T-DELIVERY-011, D-022), matched by the account's
/// verified phone. A courier with a profile can only decline; accepting is the customer app's.
class NominationRepository {
  NominationRepository(this._mobile);

  final MobileApi _mobile;

  Future<List<Nomination>> mine() async =>
      (await callApi(() => _mobile.api.couriers.courierNominationsMine())).data;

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
