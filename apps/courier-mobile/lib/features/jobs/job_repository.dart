import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';

/// An offer as the courier sees it before accepting: the store, straight-line distances and the
/// cash to collect, never the customer (D-023).
typedef Offer = CourierOffersCurrentResponse200Data;

/// The courier's active delivery with the handover details (customer contact while assigned).
typedef ActiveDelivery = CourierDeliveriesCurrentResponse200Data;

/// What the courier does to a delivery; each maps to one API route.
enum DeliveryAction { arrived, pickedUp, departed, delivered, failed, release }

/// Extra input some actions need.
class ActionInput {
  const ActionInput({
    this.collectedMinor,
    this.disputed = false,
    this.pin,
    this.cause,
    this.contactAttempts,
    this.note,
    this.reason,
  });

  /// delivered: cash kept after change, in minor units.
  final String? collectedMinor;
  final bool disputed;

  /// delivered: the customer's 4-digit code, when the delivery needs one (D-025).
  final String? pin;

  /// failed: one of the API's incident causes.
  final String? cause;
  final int? contactAttempts;
  final String? note;

  /// release: why the courier gives the delivery back.
  final String? reason;
}

/// Offers and the active delivery (`courier.work`). Failures are thrown as [ApiFailure].
class JobRepository {
  JobRepository(this._mobile);

  final MobileApi _mobile;

  Future<Offer?> currentOffer() async =>
      (await callApi(() => _mobile.api.couriers.courierOffersCurrent())).data;

  /// Returns the delivery id. The same [idempotencyKey] for retries of one tap, so a lost
  /// response never accepts twice.
  Future<String> accept(String offerId, String idempotencyKey) async =>
      (await callApi(
        () => _mobile.api.couriers.courierOffersAccept(
          offerId: offerId,
          idempotencyKey: idempotencyKey,
        ),
      )).data.deliveryId;

  Future<void> decline(String offerId) => callApi(
    () => _mobile.api.couriers.courierOffersDecline(offerId: offerId),
  );

  Future<ActiveDelivery?> currentDelivery() async =>
      (await callApi(() => _mobile.api.couriers.courierDeliveriesCurrent()))
          .data;

  /// The road from [from] to where the delivery goes now; null when no route is known.
  Future<CourierRouteDtoRoute?> route(
    String deliveryId, {
    required double lat,
    required double lng,
  }) async => (await callApi(
    () => _mobile.api.couriers.courierDeliveriesRoute(
      deliveryId: deliveryId,
      body: RouteFromDto(lat: lat, lng: lng),
    ),
  )).data.route;

  /// Sends [action] with the status the app showed ([expectedStatus]); a delivery that has moved
  /// on is a 409 `DELIVERY_STATE_CONFLICT`, never a second transition.
  Future<void> act({
    required String deliveryId,
    required DeliveryAction action,
    required String expectedStatus,
    required String idempotencyKey,
    ActionInput input = const ActionInput(),
  }) {
    final c = _mobile.api.couriers;
    final plain = DeliveryActionDto(
      expectedStatus: DeliveryActionDtoExpectedStatus.fromJson(expectedStatus),
    );
    return callApi(() async {
      switch (action) {
        case DeliveryAction.arrived:
          await c.courierDeliveriesArrived(
            deliveryId: deliveryId,
            idempotencyKey: idempotencyKey,
            body: plain,
          );
        case DeliveryAction.pickedUp:
          await c.courierDeliveriesPickedUp(
            deliveryId: deliveryId,
            idempotencyKey: idempotencyKey,
            body: plain,
          );
        case DeliveryAction.departed:
          await c.courierDeliveriesDeparted(
            deliveryId: deliveryId,
            idempotencyKey: idempotencyKey,
            body: plain,
          );
        case DeliveryAction.delivered:
          await c.courierDeliveriesDelivered(
            deliveryId: deliveryId,
            idempotencyKey: idempotencyKey,
            body: DeliveredDto(
              expectedStatus: DeliveredDtoExpectedStatus.fromJson(
                expectedStatus,
              ),
              collectedMinor: input.collectedMinor!,
              disputed: input.disputed ? true : null,
              pin: input.pin,
            ),
          );
        case DeliveryAction.failed:
          await c.courierDeliveriesFailed(
            deliveryId: deliveryId,
            idempotencyKey: idempotencyKey,
            body: FailedDto(
              expectedStatus: FailedDtoExpectedStatus.fromJson(expectedStatus),
              cause: FailedDtoCause.fromJson(input.cause),
              contactAttempts: input.contactAttempts,
              note: _blankToNull(input.note),
            ),
          );
        case DeliveryAction.release:
          await c.courierDeliveriesRelease(
            deliveryId: deliveryId,
            idempotencyKey: idempotencyKey,
            body: ReleaseDto(
              expectedStatus: ReleaseDtoExpectedStatus.fromJson(expectedStatus),
              reason: _blankToNull(input.reason),
            ),
          );
      }
    });
  }

  static String? _blankToNull(String? s) =>
      (s == null || s.trim().isEmpty) ? null : s.trim();
}
