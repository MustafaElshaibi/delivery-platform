import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/location/location_source.dart';
import '../core/providers.dart';
import 'addresses/address_repository.dart';
import 'cart/cart_repository.dart';
import 'checkout/order_repository.dart';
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
  final addresses = await ref.watch(addressesProvider.future);
  if (addresses.isEmpty) return null;
  final chosen = ref.watch(selectedAddressProvider);
  return addresses.where((a) => a.id == chosen).firstOrNull ??
      addresses.where((a) => a.isDefault).firstOrNull ??
      addresses.first;
}, retry: noRetry);

/// The market chosen where several deliver to the same point (DC-003); reset with the address.
class SelectedMarket extends Notifier<String?> {
  @override
  String? build() {
    ref.watch(deliveryAddressProvider.select((a) => a.value?.id));
    return null;
  }

  void select(String? marketId) => state = marketId;
}

final selectedMarketProvider = NotifierProvider<SelectedMarket, String?>(
  SelectedMarket.new,
);

/// Stores delivering to the delivery address; null when there is no address yet.
final browseProvider = FutureProvider<BrowseResult?>((ref) async {
  final address = await ref.watch(deliveryAddressProvider.future);
  if (address == null) return null;
  final marketId = ref.watch(selectedMarketProvider);
  return ref
      .watch(storeRepositoryProvider)
      .browse(
        GeoPoint(
          address.location.lat.toDouble(),
          address.location.lng.toDouble(),
        ),
        marketId: marketId,
      );
}, retry: noRetry);

final storeProvider = FutureProvider.family<PublicStoreDto, String>(
  (ref, storeId) => ref.watch(storeRepositoryProvider).store(storeId),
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
  @override
  Future<CartDto> build() async {
    if (_sessionKey(ref) == null) {
      return const CartDto(storeId: null, items: []);
    }
    return ref.watch(cartRepositoryProvider).get();
  }

  CartRepository get _repo => ref.read(cartRepositoryProvider);

  Future<CartDto> _apply(Future<CartDto> Function() change) async {
    final cart = await change();
    state = AsyncData(cart);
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
