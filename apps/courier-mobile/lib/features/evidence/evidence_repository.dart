import 'dart:typed_data';

import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';

/// One of the courier's files of a failed delivery, as the API lists it (no download link).
typedef Evidence = IncidentEvidenceDto;

/// The courier's photos of a failed delivery (T-DELIVERY-014). Failures are thrown as
/// [ApiFailure].
class EvidenceRepository {
  EvidenceRepository(this._mobile, this._storage);

  final MobileApi _mobile;

  /// The way to the object storage, apart from the API client.
  final SignedUpload _storage;

  Future<List<Evidence>> list(String deliveryId) async => (await callApi(
    () => _mobile.api.couriers.courierIncidentEvidenceList(
      deliveryId: deliveryId,
    ),
  )).data;

  /// Uploads [bytes] and returns the finished file's id; it is not attached to anything yet.
  Future<String> upload(
    Uint8List bytes, {
    required String contentType,
    required String fileName,
  }) async {
    final ticket = (await callApi(
      () => _mobile.api.files.filesStart(
        body: StartUploadDto(
          purpose: StartUploadDtoPurpose.incidentEvidence,
          contentType: contentType,
          sizeBytes: bytes.length,
          fileName: fileName,
        ),
      ),
    )).data;
    await _storage.put(ticket.uploadUrl, ticket.headers.contentType, bytes);
    await callApi(() => _mobile.api.files.filesComplete(fileId: ticket.fileId));
    return ticket.fileId;
  }

  /// Attaching the same file again returns what the first request attached.
  Future<Evidence> attach(String deliveryId, String fileId) async =>
      (await callApi(
        () => _mobile.api.couriers.courierIncidentEvidenceAttach(
          deliveryId: deliveryId,
          body: AttachEvidenceDto(fileId: fileId),
        ),
      )).data;

  Future<Evidence> supersede(
    String deliveryId,
    String evidenceId,
    String reason,
  ) async => (await callApi(
    () => _mobile.api.couriers.courierIncidentEvidenceSupersede(
      deliveryId: deliveryId,
      evidenceId: evidenceId,
      body: SupersedeEvidenceDto(reason: reason),
    ),
  )).data;
}
