import 'package:dp_api_client/dp_api_client.dart';

import '../networking/api_failure.dart';
import '../networking/mobile_api.dart';

typedef ChatMessage = DeliveryMessageDto;
typedef ChatThread = DeliveryMessagesDto;

/// The length the server enforces, counted in code points after trimming.
const chatMessageMax = 500;

/// One conversation. The server decides who takes part and when it ends (D-172).
abstract interface class ChatRepository {
  Future<ChatThread> load();
  Future<ChatThread> send({
    required String idempotencyKey,
    required String body,
  });

  /// Everything up to [lastMessageId] was on the screen.
  Future<void> seen(String lastMessageId);
}

/// The customer's side, by order.
class CustomerChatRepository implements ChatRepository {
  CustomerChatRepository(this._mobile, this.orderId);

  final MobileApi _mobile;
  final String orderId;

  @override
  Future<ChatThread> load() async =>
      (await callApi(() => _mobile.api.orders.ordersMessages(orderId: orderId)))
          .data;

  @override
  Future<ChatThread> send({
    required String idempotencyKey,
    required String body,
  }) async => (await callApi(
    () => _mobile.api.orders.ordersSendMessage(
      orderId: orderId,
      idempotencyKey: idempotencyKey,
      body: SendDeliveryMessageDto(body: body),
    ),
  )).data;

  @override
  Future<void> seen(String lastMessageId) => callApi(
    () => _mobile.api.orders.ordersMessagesSeen(
      orderId: orderId,
      body: DeliveryMessagesSeenDto(lastMessageId: lastMessageId),
    ),
  );
}

/// The courier's side, by delivery.
class CourierChatRepository implements ChatRepository {
  CourierChatRepository(this._mobile, this.deliveryId);

  final MobileApi _mobile;
  final String deliveryId;

  @override
  Future<ChatThread> load() async => (await callApi(
    () =>
        _mobile.api.couriers.courierDeliveriesMessages(deliveryId: deliveryId),
  )).data;

  @override
  Future<ChatThread> send({
    required String idempotencyKey,
    required String body,
  }) async => (await callApi(
    () => _mobile.api.couriers.courierDeliveriesSendMessage(
      deliveryId: deliveryId,
      idempotencyKey: idempotencyKey,
      body: SendDeliveryMessageDto(body: body),
    ),
  )).data;

  @override
  Future<void> seen(String lastMessageId) => callApi(
    () => _mobile.api.couriers.courierDeliveriesMessagesSeen(
      deliveryId: deliveryId,
      body: DeliveryMessagesSeenDto(lastMessageId: lastMessageId),
    ),
  );
}
