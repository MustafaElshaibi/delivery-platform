import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/providers.dart';
import '../shop_providers.dart';

/// The account's own courier application (T-MOBILE-008, D-022). Operations decide; the app only
/// sends the application and shows where it stands.
class CourierApplicationRepository {
  CourierApplicationRepository(this._mobile);

  final MobileApi _mobile;

  /// Null when the account has never applied or been nominated.
  Future<CourierDto?> mine() async {
    try {
      return (await callApi(
        () => _mobile.api.couriers.courierApplicationMine(),
      )).data;
    } on ServerRejection catch (e) {
      if (e.code == 'COURIER_NOT_FOUND') return null;
      rethrow;
    }
  }

  Future<List<CourierApplicationCityDto>> cities() async =>
      (await callApi(() => _mobile.api.couriers.courierApplicationCities()))
          .data;

  /// [vehicle] is the API's code.
  Future<void> apply({required String cityId, required String vehicle}) =>
      callApi(
        () => _mobile.api.couriers.courierApplicationApply(
          body: CourierApplicationDto(
            cityId: cityId,
            vehicleType: CourierApplicationDtoVehicleType.fromJson(vehicle),
          ),
        ),
      );
}

final courierApplicationRepositoryProvider = Provider(
  (ref) => CourierApplicationRepository(ref.watch(mobileApiProvider)),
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

final courierApplicationProvider = FutureProvider.autoDispose<CourierDto?>((
  ref,
) {
  _watchSession(ref);
  return ref.watch(courierApplicationRepositoryProvider).mine();
}, retry: noRetry);

final applicationCitiesProvider =
    FutureProvider.autoDispose<List<CourierApplicationCityDto>>((ref) {
      _watchSession(ref);
      return ref.watch(courierApplicationRepositoryProvider).cities();
    }, retry: noRetry);
