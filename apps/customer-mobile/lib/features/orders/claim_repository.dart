import 'dart:typed_data';

import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/photo.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/providers.dart';

/// Reports of wrong or missing items (T-PAYMENT-009). The server says what may be reported,
/// until when, and what comes back; the app never computes an amount.
class ClaimRepository {
  ClaimRepository(this._mobile, this._storage);

  final MobileApi _mobile;
  final SignedUpload _storage;

  Future<OrderClaimsDto> ofOrder(String orderId) async => (await callApi(
    () => _mobile.api.orders.customerClaimsList(orderId: orderId),
  )).data;

  /// Stores the photo and returns its file id.
  Future<String> upload(Uint8List bytes, String contentType) async {
    final ticket = (await callApi(
      () => _mobile.api.files.filesStart(
        body: StartUploadDto(
          purpose: StartUploadDtoPurpose.itemClaimPhoto,
          contentType: contentType,
          sizeBytes: bytes.length,
          fileName: 'claim.${contentType == 'image/png' ? 'png' : 'jpg'}',
        ),
      ),
    )).data;
    await _storage.put(ticket.uploadUrl, ticket.headers.contentType, bytes);
    await callApi(() => _mobile.api.files.filesComplete(fileId: ticket.fileId));
    return ticket.fileId;
  }

  Future<void> open(
    String orderId,
    OpenClaimDto body, {
    required String idempotencyKey,
  }) => callApi(
    () => _mobile.api.orders.customerClaimsOpen(
      orderId: orderId,
      idempotencyKey: idempotencyKey,
      body: body,
    ),
  );

  Future<void> respond(
    String orderId,
    String claimId, {
    required bool accept,
  }) => callApi(
    () => _mobile.api.orders.customerClaimsRespond(
      orderId: orderId,
      claimId: claimId,
      body: ReplacementResponseDto(accept: accept),
    ),
  );

  Future<void> received(
    String orderId,
    String claimId, {
    required bool received,
  }) => callApi(
    () => _mobile.api.orders.customerClaimsReceived(
      orderId: orderId,
      claimId: claimId,
      body: ReplacementReceivedDto(received: received),
    ),
  );
}

/// The camera and the photo library. Replaced in tests.
final photoPickerProvider = Provider<PhotoPicker>((ref) => DevicePhotoPicker());

/// The way to the object storage. Replaced in tests.
final claimUploadProvider = Provider(
  (ref) => SignedUpload(ref.watch(mobileApiProvider).config),
);

final claimRepositoryProvider = Provider(
  (ref) => ClaimRepository(
    ref.watch(mobileApiProvider),
    ref.watch(claimUploadProvider),
  ),
);

/// What the server says about reports on one order.
final orderClaimsProvider = FutureProvider.autoDispose
    .family<OrderClaimsDto, String>(
      (ref, orderId) => ref.watch(claimRepositoryProvider).ofOrder(orderId),
      // The section is simply absent; pulling to refresh asks again.
      retry: (_, _) => null,
    );
