import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';

/// The customer's own review of one order (T-REVIEW-001). The server decides what may still be
/// done; the app never works out the windows itself.
class ReviewRepository {
  ReviewRepository(this._mobile);

  final MobileApi _mobile;

  Future<OwnReviewStateDto> state(String orderId) async =>
      (await callApi(() => _mobile.api.reviews.reviewsGet(orderId: orderId)))
          .data;

  /// Writes or replaces the review. The same [idempotencyKey] with the same content replays the
  /// first result, so a retry after a lost response never counts as another edit.
  Future<OwnReviewStateDto> save({
    required String orderId,
    required String idempotencyKey,
    required int storeRating,
    int? courierRating,
    String? comment,
  }) async => (await callApi(
    () => _mobile.api.reviews.reviewsPut(
      orderId: orderId,
      idempotencyKey: idempotencyKey,
      body: PutReviewDto(
        storeRating: storeRating,
        courierRating: courierRating,
        comment: comment,
      ),
    ),
  )).data;
}
