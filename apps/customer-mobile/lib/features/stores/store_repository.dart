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

/// The store kinds of the one market that delivers here, each with a store to show (may be
/// empty).
final class KindsHere extends BrowseResult {
  const KindsHere(this.kinds);
  final List<PublicStoreTypeDto> kinds;
}

/// One page of the store list; [nextCursor] is null on the last one.
@immutable
class StorePage {
  const StorePage(this.stores, this.nextCursor);
  final List<PublicStoreDto> stores;
  final String? nextCursor;
}

/// One page of search results; [nextCursor] is null on the last one.
@immutable
class SearchPage {
  const SearchPage(this.results, this.nextCursor);
  final List<SearchResultDto> results;
  final String? nextCursor;
}

/// How many stores one page asks for.
const storePageSize = 20;

/// The rating the "4 stars and more" filter asks for.
const goodRating = 4;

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

  /// The kinds of store at [point]. Where markets overlap the API refuses with
  /// `MARKET_AMBIGUOUS` unless [marketId] is given; an empty list is checked against coverage to
  /// tell "we do not deliver here" from "no stores here yet".
  Future<BrowseResult> browse(GeoPoint point, {String? marketId}) async {
    try {
      final kinds = (await callApi(
        () => _mobile.api.stores.publicStoreTypesNear(
          lat: point.lat,
          lng: point.lng,
          marketId: marketId,
        ),
      )).data;
      if (kinds.isNotEmpty) return KindsHere(kinds);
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
    return const KindsHere([]);
  }

  /// The banners running at [point], in the order staff gave them. The server leaves out one
  /// that is not running or whose link leads nowhere from here (T-CONTENT-001).
  Future<List<PublicBannerDto>> banners(
    GeoPoint point, {
    String? marketId,
  }) async => (await callApi(
    () => _mobile.api.stores.publicBannersNear(
      lat: point.lat,
      lng: point.lng,
      marketId: marketId,
    ),
  )).data;

  /// Stores delivering to [point] with a running offer, open first then nearest.
  Future<List<StoreWithOfferDto>> offersNear(
    GeoPoint point, {
    String? marketId,
  }) async => (await callApi(
    () => _mobile.api.stores.nearbyOffersNear(
      lat: point.lat,
      lng: point.lng,
      marketId: marketId,
    ),
  )).data;

  /// A page of the stores delivering to [point], open first then nearest, as the server
  /// filtered them.
  Future<StorePage> stores(
    GeoPoint point, {
    String? marketId,
    String? kind,
    bool openNow = false,
    bool goodOnly = false,
    String? cursor,
  }) async {
    final response = await callApi(
      () => _mobile.api.stores.publicStoresNear(
        lat: point.lat,
        lng: point.lng,
        marketId: marketId,
        type: kind,
        openNow: openNow ? true : null,
        minRating: goodOnly ? goodRating : null,
        limit: storePageSize,
        cursor: cursor,
      ),
    );
    return StorePage(response.data, response.meta.nextCursor);
  }

  /// Stores at [point] matching [query] by name or by a product (T-CATALOG-006). The text is
  /// sent to our API only; nothing here logs it.
  Future<SearchPage> search(
    GeoPoint point,
    String query, {
    String? marketId,
    String? cursor,
    CancelToken? cancelToken,
  }) async {
    final response = await callApi(
      () => _mobile.api.stores.publicSearchFind(
        lat: point.lat,
        lng: point.lng,
        marketId: marketId,
        q: query,
        limit: storePageSize,
        cursor: cursor,
        cancelToken: cancelToken,
      ),
    );
    return SearchPage(response.data, response.meta.nextCursor);
  }

  /// With a [point] it also says about when an order arrives there.
  Future<PublicStoreDto> store(String storeId, {GeoPoint? point}) async =>
      (await callApi(
        () => _mobile.api.stores.publicStoresGet(
          storeId: storeId,
          lat: point?.lat,
          lng: point?.lng,
        ),
      )).data;

  /// The names of the branch's running offers; a quote says what one is worth.
  Future<List<PublicStoreOfferDto>> offers(String storeId) async =>
      (await callApi(
        () => _mobile.api.stores.publicStoreOffersList(storeId: storeId),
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
