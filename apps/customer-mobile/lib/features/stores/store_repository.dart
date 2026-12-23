import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';

import '../../core/l10n/market_language.dart';

import 'package:flutter/foundation.dart';

import '../../core/location/location_source.dart';

/// What browsing at a delivery point found.
@immutable
sealed class BrowseResult {
  const BrowseResult();
}

/// No platform market delivers to this point.
final class NotCovered extends BrowseResult {
  const NotCovered();
}

/// More than one market delivers here (DC-003); the customer picks one.
final class ChooseMarket extends BrowseResult {
  const ChooseMarket(this.markets);
  final List<ServingMarketDto> markets;
}

/// The branches of one market that deliver here, open or not (may be empty).
final class StoresHere extends BrowseResult {
  const StoresHere(this.stores);
  final List<PublicStoreDto> stores;
}

/// Public browse calls: coverage, branches, categories and products.
class StoreRepository {
  StoreRepository(this._mobile);

  final MobileApi _mobile;

  /// The languages of the market at [point]: [marketId] when given, else the only one.
  Future<MarketLanguages?> languages(GeoPoint point, {String? marketId}) async {
    final markets = (await callApi(
      () => _mobile.api.stores.publicCoverageAt(lat: point.lat, lng: point.lng),
    )).data.markets;
    final serving = marketId == null
        ? markets
        : markets.where((m) => m.marketId == marketId).toList();
    if (serving.length != 1) return null;
    return (
      offered: serving.single.languages,
      fallback: serving.single.defaultLanguage,
    );
  }

  /// Branches delivering to [point]. Where markets overlap the API refuses with
  /// `MARKET_AMBIGUOUS` unless [marketId] is given; an empty list is checked against coverage to
  /// tell "we do not deliver here" from "no stores here yet".
  Future<BrowseResult> browse(GeoPoint point, {String? marketId}) async {
    try {
      final stores = (await callApi(
        () => _mobile.api.stores.publicStoresNear(
          lat: point.lat,
          lng: point.lng,
          marketId: marketId,
        ),
      )).data;
      if (stores.isNotEmpty) return StoresHere(stores);
    } on ServerRejection catch (e) {
      if (e.code != 'MARKET_AMBIGUOUS') rethrow;
    }
    final coverage = (await callApi(
      () => _mobile.api.stores.publicCoverageAt(lat: point.lat, lng: point.lng),
    )).data;
    if (!coverage.covered) return const NotCovered();
    // Several markets and no choice yet, or the chosen one no longer delivers here: the
    // customer decides, the app never switches markets by itself.
    final stale =
        marketId != null &&
        !coverage.markets.any((m) => m.marketId == marketId);
    if (stale || (coverage.ambiguous && marketId == null)) {
      return ChooseMarket(coverage.markets);
    }
    return const StoresHere([]);
  }

  /// Products named like [query] in the stores that deliver to [point], grouped by store.
  Future<List<ProductSearchResultDto>> searchProducts(
    GeoPoint point,
    String query, {
    String? marketId,
  }) async => (await callApi(
    () => _mobile.api.stores.publicCatalogSearchProducts(
      lat: point.lat,
      lng: point.lng,
      marketId: marketId,
      q: query,
    ),
  )).data;

  Future<PublicStoreDto> store(String storeId) async => (await callApi(
    () => _mobile.api.stores.publicStoresGet(storeId: storeId),
  )).data;

  Future<List<PublicCategoryDto>> categories(String storeId) async =>
      (await callApi(
        () => _mobile.api.stores.publicCatalogCategories(storeId: storeId),
      )).data;

  Future<List<PublicProductDto>> products(String storeId) async =>
      (await callApi(
        () => _mobile.api.stores.publicCatalogProducts(storeId: storeId),
      )).data;
}
