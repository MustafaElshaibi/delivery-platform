/// What a push's data map may ask the app to open (T-MOBILE-013). The data is untrusted: only
/// known types and well-formed ids are followed, and the server checks access on every screen.
library;

import 'package:flutter/foundation.dart';

@immutable
sealed class PushTarget {
  const PushTarget();

  @override
  bool operator ==(Object other) =>
      other.runtimeType == runtimeType && (other as PushTarget).id == id;
  @override
  int get hashCode => Object.hash(runtimeType, id);

  String? get id => null;

  @override
  String toString() => '$runtimeType(${id ?? ''})';
}

final class OrderTarget extends PushTarget {
  const OrderTarget(this.orderId);
  final String orderId;
  @override
  String get id => orderId;
}

/// The messages with the courier of an order (T-DELIVERY-015).
final class OrderChatTarget extends PushTarget {
  const OrderChatTarget(this.orderId);
  final String orderId;
  @override
  String get id => orderId;
}

/// The messages with the customer of the courier's delivery.
final class DeliveryChatTarget extends PushTarget {
  const DeliveryChatTarget(this.deliveryId);
  final String deliveryId;
  @override
  String get id => deliveryId;
}

final class TicketTarget extends PushTarget {
  const TicketTarget(this.ticketId);
  final String ticketId;
  @override
  String get id => ticketId;
}

/// The courier's current delivery.
final class DeliveryTarget extends PushTarget {
  const DeliveryTarget(this.deliveryId);
  final String deliveryId;
  @override
  String get id => deliveryId;
}

/// The courier's pending offer.
final class OfferTarget extends PushTarget {
  const OfferTarget(this.offerId);
  final String offerId;
  @override
  String get id => offerId;
}

/// The courier's item reports to answer (T-PAYMENT-009).
final class ClaimsTarget extends PushTarget {
  const ClaimsTarget();
}

final class CashHandInTarget extends PushTarget {
  const CashHandInTarget();
}

final class CourierApplicationTarget extends PushTarget {
  const CourierApplicationTarget();
}

final class MerchantApplicationTarget extends PushTarget {
  const MerchantApplicationTarget();
}

/// Where anything unknown or malformed goes.
final class NotificationsTarget extends PushTarget {
  const NotificationsTarget();
}

const offerPushType = 'DELIVERY_OFFER';

const _orderTypes = {
  'ORDER_ACCEPTED',
  'ORDER_SCHEDULED_ACCEPTED',
  'ORDER_MAY_BE_LATE',
  'ORDER_REJECTED',
  'ORDER_EXPIRED',
  'ORDER_CANCELLED',
  'ORDER_REVISED',
  'ORDER_AMENDMENT_REQUESTED',
  'ORDER_ON_THE_WAY',
  'ORDER_DELIVERED',
  'ORDER_NOT_DELIVERED',
  'ITEM_CLAIM_REPLACEMENT_OFFERED',
  'ITEM_CLAIM_DECIDED',
};

const _deliveryTypes = {
  'DELIVERY_ASSIGNED',
  'DELIVERY_HANDOVER_CONFIRMED',
  'DELIVERY_CANCELLED',
};

final _uuid = RegExp(
  r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
  caseSensitive: false,
);

/// The value of [key] when it is a well-formed id, else null.
String? pushId(Map<String, Object?> data, String key) {
  final value = data[key];
  return value is String && _uuid.hasMatch(value) ? value : null;
}

PushTarget pushTarget(Map<String, Object?> data) {
  const other = NotificationsTarget();
  final type = data['type'];
  if (type is! String) return other;
  if (_orderTypes.contains(type)) {
    final id = pushId(data, 'orderId');
    return id == null ? other : OrderTarget(id);
  }
  if (_deliveryTypes.contains(type)) {
    final id = pushId(data, 'deliveryId');
    return id == null ? other : DeliveryTarget(id);
  }
  switch (type) {
    case offerPushType:
      final id = pushId(data, 'offerId');
      return id == null ? other : OfferTarget(id);
    case 'DELIVERY_COURIER_MESSAGE':
      final id = pushId(data, 'orderId');
      return id == null ? other : OrderChatTarget(id);
    case 'DELIVERY_CUSTOMER_MESSAGE':
      final id = pushId(data, 'deliveryId');
      return id == null ? other : DeliveryChatTarget(id);
    case 'SUPPORT_TICKET_REPLIED' || 'SUPPORT_TICKET_RESOLVED':
      final id = pushId(data, 'ticketId');
      return id == null ? other : TicketTarget(id);
    case 'CASH_HAND_IN_TO_CONFIRM':
      return const CashHandInTarget();
    case 'ITEM_CLAIM_TO_ANSWER':
      return const ClaimsTarget();
    case 'COURIER_APPLICATION_APPROVED' ||
        'COURIER_APPLICATION_REJECTED' ||
        'COURIER_SUSPENDED' ||
        'COURIER_REINSTATED':
      return const CourierApplicationTarget();
    case 'MERCHANT_APPLICATION_APPROVED' || 'MERCHANT_APPLICATION_REJECTED':
      return const MerchantApplicationTarget();
    default:
      return other;
  }
}

/// An offer push that can still be shown: well-formed, with the time it may stay on screen.
@immutable
class OfferPush {
  const OfferPush({required this.offerId, required this.lifetime});

  final String offerId;

  /// How long the notification stays before Android removes it.
  final Duration lifetime;

  /// Offers last under a minute; a longer claim is not believed.
  static const _longest = Duration(minutes: 2);

  /// Null when this is not a usable offer. [sentAt] is the provider's send time: measuring the
  /// lifetime from it uses two server clocks, so a wrong phone clock changes nothing. Messages
  /// that outlived the offer are already dropped by their time to live.
  static OfferPush? parse(
    Map<String, Object?> data, {
    DateTime? sentAt,
    DateTime Function() now = DateTime.now,
  }) {
    if (data['type'] != offerPushType) return null;
    final offerId = pushId(data, 'offerId');
    final raw = data['expiresAt'];
    final expiresAt = raw is String ? DateTime.tryParse(raw) : null;
    if (offerId == null || expiresAt == null) return null;
    final left = expiresAt.difference(sentAt ?? now());
    if (left <= Duration.zero) return null;
    return OfferPush(
      offerId: offerId,
      lifetime: left > _longest ? _longest : left,
    );
  }
}

/// The notification id of one offer: the same in the push and in the app's own alert, so the
/// two are one notification. Stable across processes (unlike `String.hashCode`), positive.
int offerNotificationId(String offerId) {
  var hash = 0x811c9dc5;
  for (final unit in offerId.toLowerCase().codeUnits) {
    hash = ((hash ^ unit) * 0x01000193) & 0x7fffffff;
  }
  return hash == 0 ? 1 : hash;
}
