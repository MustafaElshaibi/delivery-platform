import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';

/// The server-side cart. Every change returns the whole cart, which the app shows as it is: the
/// server is the source of truth for items, availability and unit prices.
class CartRepository {
  CartRepository(this._mobile);

  final MobileApi _mobile;

  Future<CartDto> get() async =>
      (await callApi(() => _mobile.api.orders.cartGet())).data;

  /// Throws [ServerRejection] `CART_STORE_MISMATCH` when the cart holds another store's items and
  /// [replaceCart] is false; the caller asks the customer before retrying with it true.
  Future<CartDto> add({
    required String storeId,
    required String productId,
    String? variantId,
    List<String> optionIds = const [],
    required int quantity,
    bool replaceCart = false,
  }) async => (await callApi(
    () => _mobile.api.orders.cartAdd(
      body: AddCartItemDto(
        storeId: storeId,
        productId: productId,
        variantId: variantId,
        optionIds: optionIds,
        quantity: quantity,
        replaceCart: replaceCart,
      ),
    ),
  )).data;

  Future<CartDto> setQuantity(String itemId, int quantity) async =>
      (await callApi(
        () => _mobile.api.orders.cartUpdate(
          itemId: itemId,
          body: UpdateCartItemDto(quantity: quantity),
        ),
      )).data;

  Future<CartDto> remove(String itemId) async =>
      (await callApi(() => _mobile.api.orders.cartRemove(itemId: itemId))).data;

  /// Fills the cart from a past order at today's prices, and names what was left out. Throws
  /// [ServerRejection] `CART_NOT_EMPTY` unless [replaceCart].
  Future<OrderAgainDto> orderAgain(
    String orderId, {
    bool replaceCart = false,
  }) async => (await callApi(
    () => _mobile.api.orders.ordersOrderAgain(
      orderId: orderId,
      body: OrderAgainRequestDto(replaceCart: replaceCart),
    ),
  )).data;

  Future<CartDto> clear() async =>
      (await callApi(() => _mobile.api.orders.cartClear())).data;
}
