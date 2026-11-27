import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';

import '../../core/location/location_source.dart';

/// The courier's own profile, availability and position (`courier.work` permission).
class CourierRepository {
  CourierRepository(this._mobile);

  final MobileApi _mobile;

  Future<CourierDto> me() async =>
      (await callApi(() => _mobile.api.couriers.courierSelfMe())).data;

  /// Throws `COURIER_NOT_APPROVED` when going online is not allowed.
  Future<CourierDto> setAvailable(bool available) async => (await callApi(
    () => _mobile.api.couriers.courierSelfAvailability(
      body: AvailabilityDto(available: available),
    ),
  )).data;

  /// Accepted only while AVAILABLE or delivering (`COURIER_NOT_ON_DUTY` otherwise). Returns the
  /// server's flag: null when the point is used for dispatch, `STALE` or `IMPLAUSIBLE_SPEED`
  /// when it was stored but ignored.
  Future<String?> report(LocationFix fix) async {
    final result = (await callApi(
      () => _mobile.api.couriers.courierSelfLocation(
        body: LocationFixDto(
          lat: fix.lat,
          lng: fix.lng,
          recordedAt: fix.recordedAt.toUtc().toIso8601String(),
        ),
      ),
    )).data;
    return result.accepted ? null : result.flag?.toJson();
  }
}
