import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';

import '../../core/location/location_source.dart';

/// The customer's saved delivery addresses. The server validates every field and the location.
class AddressRepository {
  AddressRepository(this._mobile);

  final MobileApi _mobile;

  Future<List<AddressDto>> list() async =>
      (await callApi(() => _mobile.api.me.addressesList())).data;

  Future<CoverageDto> _coverage(GeoPoint point) async => (await callApi(
    () => _mobile.api.stores.publicCoverageAt(lat: point.lat, lng: point.lng),
  )).data;

  /// Whether the platform delivers to [point] at all. The server decides again on every order.
  Future<bool> covers(GeoPoint point) async => (await _coverage(point)).covered;

  /// Streets, areas and landmarks by name, those near [near] first. They only move the map: the
  /// point under the pin is what is saved. Empty when the search does not answer.
  Future<List<MapPlaceDto>> searchPlaces(
    String query, {
    required GeoPoint near,
    required String language,
  }) async => (await callApi(
    () => _mobile.api.maps.mapPlacesSearch(
      q: query,
      lat: near.lat,
      lng: near.lng,
      language: MapPlacesSearchLanguage.fromJson(language),
    ),
  )).data.places;

  /// What is at [point], for a line under the map; null when nothing is known.
  Future<MapPlaceDto?> placeAt(GeoPoint point, String language) async =>
      (await callApi(
        () => _mobile.api.maps.mapPlacesReverse(
          lat: point.lat,
          lng: point.lng,
          language: MapPlacesReverseLanguage.fromJson(language),
        ),
      )).data.places.firstOrNull;

  /// Whether the platform delivers to [point], and the typed fields of the address form there
  /// (T-GEO-009): empty where nothing delivers yet, or where the markets at the pin are in
  /// different countries.
  Future<({bool covered, List<AddressFieldRuleDto> rules})> formAt(
    GeoPoint point,
  ) async {
    final coverage = await _coverage(point);
    return (covered: coverage.covered, rules: await _rules(coverage));
  }

  Future<List<AddressFieldRuleDto>> _rules(CoverageDto coverage) async {
    final countries = {for (final m in coverage.markets) m.countryCode};
    final country = countries.length == 1 ? countries.single : null;
    if (country == null) return const [];
    return (await callApi(
      () => _mobile.api.stores.addressRulesGet(country: country),
    )).data;
  }

  Future<AddressDto> create({
    required String label,
    required String details,
    String? courierNotes,
    required GeoPoint location,
    bool makeDefault = false,
    String? marketId,
    Map<String, String> fields = const {},
  }) async {
    String? field(String name) {
      final value = fields[name]?.trim();
      return (value == null || value.isEmpty) ? null : value;
    }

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
          region: field('region'),
          city: field('city'),
          district: field('district'),
          street: field('street'),
          building: field('building'),
          floor: field('floor'),
          unit: field('unit'),
          postalCode: field('postalCode'),
          landmark: field('landmark'),
        ),
      ),
    )).data;
  }

  /// Changes the words of [address]; its place on the map stays. Only what differs is sent: the
  /// server holds an old address to today's required fields once its description changes.
  Future<void> edit(
    AddressDto address, {
    required String label,
    required String details,
    required String courierNotes,
  }) => callApi(
    () => _mobile.api.me.addressesUpdate(
      addressId: address.id,
      body: UpdateAddressDto(
        label: label.trim() == address.label ? null : label.trim(),
        details: details.trim() == address.details ? null : details.trim(),
        // Empty clears the notes.
        courierNotes: courierNotes.trim() == (address.courierNotes ?? '')
            ? null
            : courierNotes.trim(),
      ),
    ),
  );

  Future<void> remove(String addressId) =>
      callApi(() => _mobile.api.me.addressesRemove(addressId: addressId));

  Future<void> makeDefault(String addressId) =>
      callApi(() => _mobile.api.me.addressesSetDefault(addressId: addressId));

  /// Binds the address to the market the customer chose where several serve it (DC-003).
  Future<AddressDto> setMarket(String addressId, String marketId) async =>
      (await callApi(
        () => _mobile.api.me.addressesUpdate(
          addressId: addressId,
          body: UpdateAddressDto(marketId: marketId),
        ),
      )).data;
}
