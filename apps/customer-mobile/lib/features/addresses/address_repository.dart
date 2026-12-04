import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';

import '../../core/location/location_source.dart';

/// The customer's saved delivery addresses. The server validates every field and the location.
class AddressRepository {
  AddressRepository(this._mobile);

  final MobileApi _mobile;

  Future<List<AddressDto>> list() async =>
      (await callApi(() => _mobile.api.me.addressesList())).data;

  Future<AddressDto> create({
    required String label,
    required String details,
    String? courierNotes,
    required GeoPoint location,
    bool makeDefault = false,
    String? marketId,
  }) async {
    final notes = courierNotes?.trim();
    return (await callApi(
      () => _mobile.api.me.addressesCreate(
        body: CreateAddressDto(
          label: label.trim(),
          details: details.trim(),
          courierNotes: (notes == null || notes.isEmpty) ? null : notes,
          location: LocationDto(lat: location.lat, lng: location.lng),
          makeDefault: makeDefault,
          marketId: marketId,
        ),
      ),
    )).data;
  }

  /// Binds the address to the market the customer chose where several serve it (DC-003).
  Future<AddressDto> setMarket(String addressId, String marketId) async =>
      (await callApi(
        () => _mobile.api.me.addressesUpdate(
          addressId: addressId,
          body: UpdateAddressDto(marketId: marketId),
        ),
      )).data;
}
