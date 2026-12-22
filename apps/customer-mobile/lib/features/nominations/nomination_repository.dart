import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/providers.dart';

typedef Nomination = MyCourierNominationDto;

/// Store courier nominations for the signed-in account (T-DELIVERY-011, D-022). The API matches
/// them by the account's verified phone; any signed-in account may answer.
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

/// The pending nominations. Nothing is asked without a verified phone, since none could match.
final nominationsProvider = FutureProvider.autoDispose<List<Nomination>>((
  ref,
) async {
  // Another account must never see the last one's list.
  ref.watch(
    sessionStateProvider.select(
      (s) => switch (s.value) {
        SignedIn(:final sessionId) => sessionId,
        _ => null,
      },
    ),
  );
  final verified = ref.watch(
    profileProvider.select((p) => p.value?.phoneVerified ?? false),
  );
  if (!verified) return const [];
  return ref.read(nominationRepositoryProvider).mine();
}, retry: (_, _) => null);
