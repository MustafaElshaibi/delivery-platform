import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/l10n/market_language.dart';
import '../core/location/location_source.dart';
import '../core/providers.dart';
import 'addresses/address_repository.dart';
import 'cart/cart_repository.dart';
import 'checkout/order_repository.dart';
import 'favourites/favourite_repository.dart';
import 'reviews/review_repository.dart';
import 'stores/store_repository.dart';

/// Network-backed providers never retry by themselves: screens offer a retry, so an offline
/// device does not keep calling the API.
Duration? noRetry(int _, Object _) => null;

final locationSourceProvider = Provider<LocationSource>(
  (ref) => const DeviceLocationSource(),
);

final addressRepositoryProvider = Provider(
  (ref) => AddressRepository(ref.watch(mobileApiProvider)),
);
final storeRepositoryProvider = Provider(
  (ref) => StoreRepository(ref.watch(mobileApiProvider)),
);
final cartRepositoryProvider = Provider(
  (ref) => CartRepository(ref.watch(mobileApiProvider)),
);
final orderRepositoryProvider = Provider(
  (ref) => OrderRepository(ref.watch(mobileApiProvider)),
);

final reviewRepositoryProvider = Provider(
  (ref) => ReviewRepository(ref.watch(mobileApiProvider)),
);

/// Recomputed for each session, so a new account never sees the previous one's data.
String? _sessionKey(Ref ref) => switch (ref.watch(sessionStateProvider).value) {
  SignedIn(:final sessionId) => sessionId,
  _ => null,
};

final addressesProvider = FutureProvider<List<AddressDto>>((ref) async {
  if (_sessionKey(ref) == null) return const [];
  return ref.watch(addressRepositoryProvider).list();
}, retry: noRetry);

/// The address the customer chose to deliver to in this run; null means the default one.
class SelectedAddress extends Notifier<String?> {
  @override
  String? build() {
    _sessionKey(ref);
    return null;
  }

  void select(String? addressId) => state = addressId;
}

final selectedAddressProvider = NotifierProvider<SelectedAddress, String?>(
  SelectedAddress.new,
);

/// Where browsing and checkout deliver to: the chosen address, else the default, else the first.
/// Null when the customer has no address yet. Stores are listed for this point, and the quote
/// is asked for the same address, so a store shown is a store that can deliver there.
final deliveryAddressProvider = FutureProvider<AddressDto?>((ref) async {
  final chosen = ref.watch(selectedAddressProvider);
  final addresses = await ref.watch(addressesProvider.future);
  if (addresses.isEmpty) return null;
  return addresses.where((a) => a.id == chosen).firstOrNull ??
      addresses.where((a) => a.isDefault).firstOrNull ??
      addresses.first;
}, retry: noRetry);

/// What the delivery address's market offers; null without an address or a single serving
/// market, and while unknown, so the app then follows the phone.
final marketLanguagesProvider = FutureProvider<MarketLanguages?>((ref) async {
  final stores = ref.watch(storeRepositoryProvider);
  final address = await ref.watch(deliveryAddressProvider.future);
  if (address == null) return null;
  return stores.languages(
    GeoPoint(address.location.lat.toDouble(), address.location.lng.toDouble()),
    marketId: address.marketId,
  );
}, retry: noRetry);

/// What there is at the delivery address; null when there is no address yet.
final browseProvider = FutureProvider<BrowseResult?>((ref) async {
  final stores = ref.watch(storeRepositoryProvider);
  final address = await ref.watch(deliveryAddressProvider.future);
  if (address == null) return null;
  return stores.browse(
    GeoPoint(address.location.lat.toDouble(), address.location.lng.toDouble()),
    marketId: address.marketId,
  );
}, retry: noRetry);

/// The banners of the delivery address's market. The home shows nothing while they are unknown.
final bannersProvider = FutureProvider<List<PublicBannerDto>>((ref) async {
  final stores = ref.watch(storeRepositoryProvider);
  final address = await ref.watch(deliveryAddressProvider.future);
  if (address == null) return const [];
  return stores.banners(
    GeoPoint(address.location.lat.toDouble(), address.location.lng.toDouble()),
    marketId: address.marketId,
  );
}, retry: noRetry);

/// Stores with a running offer at the delivery address. Nothing depends on it: where it is
/// unknown, no offer is shown.
final offersProvider = FutureProvider<List<StoreWithOfferDto>>((ref) async {
  final stores = ref.watch(storeRepositoryProvider);
  final address = await ref.watch(deliveryAddressProvider.future);
  if (address == null) return const [];
  return stores.offersNear(
    GeoPoint(address.location.lat.toDouble(), address.location.lng.toDouble()),
    marketId: address.marketId,
  );
}, retry: noRetry);

/// Which stores a list shows: one kind or all, and its filters.
typedef StoreQuery = ({String? kind, bool openNow, bool goodOnly});

/// The pages read so far of one store list.
class StoreFeed {
  const StoreFeed(
    this.stores,
    this.nextCursor, {
    this.loadingMore = false,
    this.moreError,
  });

  final List<PublicStoreDto> stores;
  final String? nextCursor;
  final bool loadingMore;

  /// Why the next page could not be read; it is asked again only when the customer says so.
  final Object? moreError;
}

/// The stores of a [StoreQuery] at the delivery address, page by page.
class StoreFeedController extends AsyncNotifier<StoreFeed> {
  StoreFeedController(this.query);

  final StoreQuery query;

  /// Told apart so a page asked before a reload is never appended after it.
  int _generation = 0;
  Future<StorePage> Function(String? cursor)? _page;

  @override
  Future<StoreFeed> build() async {
    _generation++;
    final repository = ref.watch(storeRepositoryProvider);
    final address = await ref.watch(deliveryAddressProvider.future);
    if (address == null) return const StoreFeed([], null);
    final point = GeoPoint(
      address.location.lat.toDouble(),
      address.location.lng.toDouble(),
    );
    Future<StorePage> page(String? cursor) => repository.stores(
      point,
      marketId: address.marketId,
      kind: query.kind,
      openNow: query.openNow,
      goodOnly: query.goodOnly,
      cursor: cursor,
    );
    _page = page;
    final first = await page(null);
    return StoreFeed(first.stores, first.nextCursor);
  }

  Future<void> loadMore() async {
    final feed = state.value;
    final cursor = feed?.nextCursor;
    final page = _page;
    if (feed == null || cursor == null || page == null || feed.loadingMore) {
      return;
    }
    final generation = _generation;
    state = AsyncData(StoreFeed(feed.stores, cursor, loadingMore: true));
    StoreFeed next;
    try {
      final more = await page(cursor);
      final seen = {for (final store in feed.stores) store.id};
      next = StoreFeed([
        ...feed.stores,
        ...more.stores.where((store) => !seen.contains(store.id)),
      ], more.nextCursor);
    } catch (error) {
      next = StoreFeed(feed.stores, cursor, moreError: error);
    }
    if (ref.mounted && generation == _generation) state = AsyncData(next);
  }
}

final storeFeedProvider = AsyncNotifierProvider.autoDispose
    .family<StoreFeedController, StoreFeed, StoreQuery>(
      StoreFeedController.new,
      retry: noRetry,
    );

/// The customer status of an order that waits for the customer's answer.
const actionRequired = 'ACTION_REQUIRED';

/// The newest order still on its way, from the customer's own order list; null without one. An
/// order that waits for the customer goes first: it has a deadline.
final activeOrderProvider = FutureProvider.autoDispose<OrderSummaryDto?>((
  ref,
) async {
  if (_sessionKey(ref) == null) return null;
  final orders = await ref.watch(orderRepositoryProvider).orders();
  final active = <OrderSummaryDtoStatus>{
    OrderSummaryDtoStatus.awaitingPayment,
    OrderSummaryDtoStatus.placed,
    OrderSummaryDtoStatus.accepted,
    OrderSummaryDtoStatus.preparing,
    OrderSummaryDtoStatus.ready,
  };
  final onTheWay = orders.where((o) => active.contains(o.status));
  // An order scheduled for later does not hide one that is on its way now.
  return onTheWay
          .where((o) => o.customerStatus == actionRequired)
          .firstOrNull ??
      onTheWay.where((o) => o.customerStatus != 'SCHEDULED').firstOrNull ??
      onTheWay.firstOrNull;
}, retry: noRetry);

/// A store, with its arrival time where the delivery address is known.
final storeProvider = FutureProvider.family<PublicStoreDto, String>((
  ref,
  storeId,
) async {
  final stores = ref.watch(storeRepositoryProvider);
  GeoPoint? point;
  try {
    final address = await ref.watch(deliveryAddressProvider.future);
    if (address != null) {
      point = GeoPoint(
        address.location.lat.toDouble(),
        address.location.lng.toDouble(),
      );
    }
  } on Object {
    // The store page does not depend on the addresses.
  }
  return stores.store(storeId, point: point);
}, retry: noRetry);

final storeOffersProvider =
    FutureProvider.family<List<PublicStoreOfferDto>, String>(
      (ref, storeId) => ref.watch(storeRepositoryProvider).offers(storeId),
      retry: noRetry,
    );

/// The delivery time chosen at checkout for the cart of one store, kept while the app runs so
/// that leaving checkout (to confirm a phone, say) does not lose it. Checkout asks the server
/// again whether it is still offered before using it.
class LaterChoice extends Notifier<({String storeId, DateTime startsAt})?> {
  @override
  ({String storeId, DateTime startsAt})? build() {
    _sessionKey(ref);
    return null;
  }

  void choose(String storeId, DateTime startsAt) =>
      state = (storeId: storeId, startsAt: startsAt);

  void clear() => state = null;
}

final laterChoiceProvider =
    NotifierProvider<LaterChoice, ({String storeId, DateTime startsAt})?>(
      LaterChoice.new,
    );

/// What a store offers for later, asked only for the page of a store that is closed now.
final laterWindowsProvider = FutureProvider.autoDispose
    .family<CheckoutWindowsDto, String>(
      (ref, storeId) => ref.watch(orderRepositoryProvider).windows(storeId),
      retry: noRetry,
    );

final categoriesProvider =
    FutureProvider.family<List<PublicCategoryDto>, String>(
      (ref, storeId) => ref.watch(storeRepositoryProvider).categories(storeId),
      retry: noRetry,
    );

final productsProvider = FutureProvider.family<List<PublicProductDto>, String>(
  (ref, storeId) => ref.watch(storeRepositoryProvider).products(storeId),
  retry: noRetry,
);

/// The customer's cart as the server last returned it. Changes go through the methods below,
/// which replace the state with the server's answer and rethrow refusals to the caller.
class CartController extends AsyncNotifier<CartDto> {
  /// Moves on whenever the build in use ends: rebuild, invalidation or disposal.
  int _generation = 0;

  @override
  Future<CartDto> build() async {
    ref.onDispose(() => _generation++);
    if (_sessionKey(ref) == null) {
      return const CartDto(storeId: null, items: []);
    }
    return ref.watch(cartRepositoryProvider).get();
  }

  CartRepository get _repo => ref.read(cartRepositoryProvider);

  Future<CartDto> _apply(Future<CartDto> Function() change) async {
    final generation = _generation;
    final cart = await change();
    if (generation == _generation) {
      state = AsyncData(cart);
    } else if (ref.mounted) {
      // Reloaded or signed in anew meanwhile: the newer build may have read the cart before
      // this change, and this answer may belong to the earlier session. Read it again.
      ref.invalidateSelf();
    }
    return cart;
  }

  Future<CartDto> add({
    required String storeId,
    required String productId,
    String? variantId,
    List<String> optionIds = const [],
    required int quantity,
    bool replaceCart = false,
  }) => _apply(
    () => _repo.add(
      storeId: storeId,
      productId: productId,
      variantId: variantId,
      optionIds: optionIds,
      quantity: quantity,
      replaceCart: replaceCart,
    ),
  );

  Future<CartDto> setQuantity(String itemId, int quantity) => _apply(
    () => quantity <= 0
        ? _repo.remove(itemId)
        : _repo.setQuantity(itemId, quantity),
  );

  Future<CartDto> remove(String itemId) => _apply(() => _repo.remove(itemId));

  Future<CartDto> clear() => _apply(_repo.clear);

  /// Order again: the server's report, after the cart it returned is shown.
  Future<ReorderDto> reorder(
    String orderId, {
    required bool replaceCart,
  }) async {
    late ReorderDto result;
    await _apply(() async {
      result = await _repo.reorder(orderId, replaceCart: replaceCart);
      return result.cart;
    });
    return result;
  }
}

final cartProvider = AsyncNotifierProvider<CartController, CartDto>(
  CartController.new,
  retry: noRetry,
);

/// Number of items in the cart, for the cart button.
final cartCountProvider = Provider<int>((ref) {
  final items = ref.watch(cartProvider).value?.items ?? const <CartItemDto>[];
  return items.fold(0, (sum, item) => sum + item.quantity.toInt());
});

final favouriteRepositoryProvider = Provider(
  (ref) => FavouriteRepository(ref.watch(mobileApiProvider)),
);

/// The stores the customer marked. A change is shown once the server has taken it.
class FavouriteIds extends AsyncNotifier<Set<String>> {
  @override
  Future<Set<String>> build() async {
    if (_sessionKey(ref) == null) return const {};
    return ref.watch(favouriteRepositoryProvider).ids();
  }

  Future<void> mark(String storeId, bool marked) async {
    final repository = ref.read(favouriteRepositoryProvider);
    await (marked ? repository.add(storeId) : repository.remove(storeId));
    if (!ref.mounted) return;
    final ids = {...?state.value};
    marked ? ids.add(storeId) : ids.remove(storeId);
    state = AsyncData(ids);
  }
}

final favouriteIdsProvider = AsyncNotifierProvider<FavouriteIds, Set<String>>(
  FavouriteIds.new,
  retry: noRetry,
);

/// The favourites that can be shown at the delivery address, and how many are marked in all.
/// Null when there is no address yet.
final favouriteStoresProvider =
    FutureProvider.autoDispose<({List<PublicStoreDto> stores, int marked})?>((
      ref,
    ) async {
      final repository = ref.watch(favouriteRepositoryProvider);
      final address = await ref.watch(deliveryAddressProvider.future);
      if (address == null) return null;
      final marked = (await ref.watch(favouriteIdsProvider.future)).length;
      if (marked == 0) return (stores: const <PublicStoreDto>[], marked: 0);
      final stores = await repository.list(
        GeoPoint(
          address.location.lat.toDouble(),
          address.location.lng.toDouble(),
        ),
        marketId: address.marketId,
      );
      return (stores: stores, marked: marked);
    }, retry: noRetry);
