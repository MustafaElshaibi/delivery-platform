import 'dart:typed_data';

import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/map.dart' show MapPlace;

typedef CourierContact = OrdersCourierResponse200Data;

/// Quotes, orders and their payment. Prices, fees, rounding and totals all come from the server
/// (plan §19.4); the app never adds anything up.
class OrderRepository {
  OrderRepository(this._mobile);

  final MobileApi _mobile;

  /// A fresh, server-computed price for the current cart delivered to [addressId].
  Future<QuoteDto> quote(
    String addressId, {
    bool online = false,
    String? promoCode,
    DateTime? windowStartsAt,
  }) async => (await callApi(
    () => _mobile.api.orders.cartQuote(
      body: QuoteRequestDto(
        addressId: addressId,
        paymentMethod: online
            ? QuoteRequestDtoPaymentMethod.online
            : QuoteRequestDtoPaymentMethod.cash,
        promoCode: promoCode,
        // Null: an order for now, and the field is not sent.
        windowStartsAt: windowStartsAt,
      ),
    ),
  )).data;

  /// The delivery times a store offers for later (T-ORDER-011).
  Future<CheckoutWindowsDto> windows(String storeId) async =>
      (await callApi(() => _mobile.api.orders.cartWindows(storeId: storeId)))
          .data;

  /// Who has the order now, or null (T-DELIVERY-015).
  Future<CourierContact?> courier(String orderId) async =>
      (await callApi(() => _mobile.api.orders.ordersCourier(orderId: orderId)))
          .data;

  /// A stored quote, for example the fresh one a `QUOTE_CHANGED` refusal names.
  Future<QuoteDto> storedQuote(String quoteId) async =>
      (await callApi(() => _mobile.api.orders.ordersQuote(quoteId: quoteId)))
          .data;

  /// Places an order for [quoteId]. The same [idempotencyKey] with the same body replays the
  /// first result, so a retry after a lost response never creates a second order.
  Future<OrderDto> place({
    required String quoteId,
    required String addressId,
    required String idempotencyKey,
    bool online = false,
    PlaceOrderDtoMissingItemsPolicy? missingItemsPolicy,
    String? customerPaysWithMinor,
    List<PlaceOrderDtoDeliveryInstructionsItemValue> deliveryInstructions =
        const [],
  }) async => (await callApi(
    () => _mobile.api.orders.ordersPlace(
      idempotencyKey: idempotencyKey,
      body: PlaceOrderDto(
        quoteId: quoteId,
        addressId: addressId,
        paymentMethod: online
            ? PlaceOrderDtoPaymentMethod.online
            : PlaceOrderDtoPaymentMethod.cash,
        missingItemsPolicy: missingItemsPolicy,
        customerPaysWithMinor: customerPaysWithMinor,
        deliveryInstructions: deliveryInstructions.isEmpty
            ? null
            : [
                for (final v in deliveryInstructions)
                  PlaceOrderDtoDeliveryInstructionsItemKnown(v),
              ],
      ),
    ),
  )).data;

  /// Starts or resumes paying for an online order: the provider's page to open. Never keep, log
  /// or share its address.
  Future<CheckoutSessionDto> startPayment(
    String orderId, {
    required String idempotencyKey,
  }) async => (await callApi(
    () => _mobile.api.payments.customerPaymentCheckoutSession(
      orderId: orderId,
      idempotencyKey: idempotencyKey,
    ),
  )).data;

  /// What the server knows about the online payment of an order.
  Future<OnlinePaymentDto> payment(String orderId) async => (await callApi(
    () => _mobile.api.payments.customerPaymentStatus(orderId: orderId),
  )).data;

  /// Cancels the order (D-007: no fee while it is not accepted; the server decides). The same
  /// [idempotencyKey] with the same [expectedStatus] replays the first result.
  Future<void> cancel({
    required String orderId,
    required OrderActionDtoExpectedStatus expectedStatus,
    required String idempotencyKey,
  }) => callApi(
    () => _mobile.api.orders.customerOrderActionsCancel(
      orderId: orderId,
      idempotencyKey: idempotencyKey,
      body: OrderActionDto(expectedStatus: expectedStatus),
    ),
  );

  /// Says whether the recorded cash is right (T-PAY-CASH-005). [recordedMinor] is the amount the
  /// screen showed; [customerAmountMinor] only with a different amount.
  Future<void> answerCash({
    required String orderId,
    required CashAnswerBodyDtoAnswer answer,
    required String recordedMinor,
    String? customerAmountMinor,
    required String idempotencyKey,
  }) => callApi(
    () => _mobile.api.orders.orderCashAnswerAnswer(
      orderId: orderId,
      idempotencyKey: idempotencyKey,
      body: CashAnswerBodyDto(
        answer: answer,
        recordedMinor: recordedMinor,
        customerAmountMinor: customerAmountMinor,
      ),
    ),
  );

  /// Answers the pending change of an order. [amendmentId] is the proposal the screen showed, so
  /// a later one is never answered unseen. The same [idempotencyKey] replays the first result.
  Future<void> answerAmendment({
    required String orderId,
    required String amendmentId,
    required bool approve,
    required String idempotencyKey,
  }) {
    final body = AmendmentDecisionDto(
      expectedStatus: AmendmentDecisionDtoExpectedStatus.placed,
      amendmentId: amendmentId,
    );
    final orders = _mobile.api.orders;
    return callApi<Object?>(
      () => approve
          ? orders.customerOrderActionsApproveAmendment(
              orderId: orderId,
              idempotencyKey: idempotencyKey,
              body: body,
            )
          : orders.customerOrderActionsDeclineAmendment(
              orderId: orderId,
              idempotencyKey: idempotencyKey,
              body: body,
            ),
    );
  }

  Future<OrderDto> order(String orderId) async =>
      (await callApi(() => _mobile.api.orders.ordersGet(orderId: orderId)))
          .data;

  /// The steps the order has passed, with their times; oldest first.
  Future<List<OrderTimelineDto>> timeline(String orderId) async =>
      (await callApi(() => _mobile.api.orders.ordersTimeline(orderId: orderId)))
          .data;

  /// The receipt of a delivered order.
  Future<ReceiptDto> receipt(String orderId) async =>
      (await callApi(() => _mobile.api.orders.ordersReceipt(orderId: orderId)))
          .data;

  /// The same receipt as a PDF in the platform's design, in the language it is shown in.
  Future<Uint8List> receiptPdf(String orderId, String languageCode) async =>
      Uint8List.fromList(
        await callApi(
          () => _mobile.api.orders.ordersReceiptFile(
            orderId: orderId,
            language: languageCode == 'en'
                ? OrdersReceiptFileLanguage.en
                : OrdersReceiptFileLanguage.ar,
          ),
        ),
      );

  /// Whether the handover of [orderId] needs the delivery code (D-025), never the code itself.
  Future<DeliveryPinDto> deliveryPin(String orderId) async => (await callApi(
    () => _mobile.api.orders.ordersDeliveryPin(orderId: orderId),
  )).data;

  /// Issues a new delivery code and returns it (only in this response). Earlier codes stop
  /// working; wrong attempts so far still count.
  Future<DeliveryPinDto> issueDeliveryPin(String orderId) async =>
      (await callApi(
        () => _mobile.api.orders.ordersIssueDeliveryPin(orderId: orderId),
      )).data;

  /// Where the order is: a position only when the server allows one.
  Future<TrackingDto> tracking(String orderId) async =>
      (await callApi(() => _mobile.api.orders.ordersTracking(orderId: orderId)))
          .data;

  /// The map of a place, if one is switched on.
  Future<MapTilesDto> mapTiles(MapPlace place) async => (await callApi(
    () => _mobile.api.maps.mapTilesTiles(
      cityId: place.cityId,
      lat: place.lat,
      lng: place.lng,
    ),
  )).data;

  Future<List<OrderSummaryDto>> orders() async =>
      (await callApi(() => _mobile.api.orders.ordersList())).data;
}
