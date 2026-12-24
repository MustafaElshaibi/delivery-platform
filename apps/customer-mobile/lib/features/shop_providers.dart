import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/l10n/market_language.dart';
import '../core/location/location_source.dart';
import '../core/providers.dart';
import 'addresses/address_repository.dart';
import 'cart/cart_repository.dart';
import 'checkout/order_repository.dart';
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
  return onTheWay
          .where((o) => o.customerStatus == actionRequired)
          .firstOrNull ??
      onTheWay.firstOrNull;
}, retry: noRetry);

final storeProvider = FutureProvider.family<PublicStoreDto, String>(
  (ref, storeId) => ref.watch(storeRepositoryProvider).store(storeId),
  retry: noRetry,
);

/// The customer's favourite stores, and whether each delivers to the chosen address.
class FavouritesController extends AsyncNotifier<List<FavouriteStoreDto>> {
  /// Moves on whenever the build in use ends, so an answer never lands in another session.
  int _generation = 0;

  @override
  Future<List<FavouriteStoreDto>> build() async {
    ref.onDispose(() => _generation++);
    if (_sessionKey(ref) == null) return const [];
    final repository = ref.watch(storeRepositoryProvider);
    final address = await ref.watch(deliveryAddressProvider.future);
    return repository.favourites(
      point: address == null
          ? null
          : GeoPoint(
              address.location.lat.toDouble(),
              address.location.lng.toDouble(),
            ),
      marketId: address?.marketId,
    );
  }

  /// Shown at once when the server has agreed; the list is then read again, because only the
  /// server knows whether a new one delivers here.
  Future<void> set(PublicStoreDto store, bool keep) async {
    final generation = _generation;
    await ref.read(storeRepositoryProvider).setFavourite(store.id, keep: keep);
    if (!ref.mounted) return;
    if (generation == _generation) {
      final others = [
        for (final f in state.value ?? const <FavouriteStoreDto>[])
          if (f.store.id != store.id) f,
      ];
      state = AsyncData([
        if (keep) FavouriteStoreDto(store: store, delivers: null),
        ...others,
      ]);
    }
    ref.invalidateSelf();
  }
}

final favouritesProvider =
    AsyncNotifierProvider<FavouritesController, List<FavouriteStoreDto>>(
      FavouritesController.new,
      retry: noRetry,
    );

final storeOffersProvider =
    FutureProvider.family<List<PublicStoreOfferDto>, String>(
      (ref, storeId) => ref.watch(storeRepositoryProvider).offers(storeId),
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

  /// Fills the cart from a past order; returns the lines that cannot be sold now.
  Future<List<SkippedLineDto>> orderAgain(
    String orderId, {
    bool replaceCart = false,
  }) async {
    var skipped = const <SkippedLineDto>[];
    await _apply(() async {
      final filled = await _repo.orderAgain(orderId, replaceCart: replaceCart);
      skipped = filled.skipped;
      return filled.cart;
    });
    return skipped;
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
