import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';

import '../../core/location/location_source.dart';

/// The customer's favourite stores (T-MOBILE-011). The server decides which of them can be
/// shown at a point, as it does for the store list.
class FavouriteRepository {
  FavouriteRepository(this._mobile);

  final MobileApi _mobile;

  Future<Set<String>> ids() async =>
      (await callApi(() => _mobile.api.me.favouriteStoresIds())).data.storeIds
          .toSet();

  Future<List<PublicStoreDto>> list(GeoPoint point, {String? marketId}) async =>
      (await callApi(
        () => _mobile.api.me.favouriteStoresList(
          lat: point.lat,
          lng: point.lng,
          marketId: marketId,
        ),
      )).data;

  Future<void> add(String storeId) async {
    await callApi(() => _mobile.api.me.favouriteStoresAdd(storeId: storeId));
  }

  Future<void> remove(String storeId) async {
    await callApi(() => _mobile.api.me.favouriteStoresRemove(storeId: storeId));
  }
}
