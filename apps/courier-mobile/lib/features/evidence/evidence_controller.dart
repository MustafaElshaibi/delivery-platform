import 'dart:async';
import 'dart:convert';

import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/providers.dart';
import '../jobs/job_controller.dart';
import '../work/duty_controller.dart';
import 'evidence_repository.dart';
import 'photo_picker.dart';

/// The way to the object storage. Replaced in tests.
final signedUploadProvider = Provider(
  (ref) => SignedUpload(ref.watch(mobileApiProvider).config),
);

final evidenceRepositoryProvider = Provider(
  (ref) => EvidenceRepository(
    ref.watch(mobileApiProvider),
    ref.watch(signedUploadProvider),
  ),
);

/// Which delivery an incident, a report or an open camera belongs to, kept across restarts.
final evidenceStoreProvider = Provider<ValueStore>(
  (ref) => SecureValueStore('dp.courier.evidence'),
);

/// The delivery a photo or an incident belongs to.
@immutable
class DeliveryRef {
  const DeliveryRef(this.deliveryId, this.storeName);

  final String deliveryId;
  final String storeName;

  Map<String, String> toJson() => {'id': deliveryId, 'store': storeName};

  static DeliveryRef? fromJson(Object? json) => switch (json) {
    {'id': final String id, 'store': final String store} => DeliveryRef(
      id,
      store,
    ),
    _ => null,
  };
}

/// A photo taken in this session that is not attached yet.
@immutable
class PendingPhoto {
  const PendingPhoto({
    required this.localId,
    required this.deliveryId,
    required this.bytes,
    required this.contentType,
    required this.fileName,
    this.uploading = false,
    this.problem,
    this.fileId,
  });

  final String localId;
  final String deliveryId;
  final Uint8List bytes;
  final String contentType;
  final String fileName;
  final bool uploading;

  /// Why the last upload failed (an [ApiFailure]).
  final Object? problem;

  /// Set once the bytes are stored, so a retry only attaches.
  final String? fileId;

  PendingPhoto copy({bool? uploading, Object? problem, String? fileId}) =>
      PendingPhoto(
        localId: localId,
        deliveryId: deliveryId,
        bytes: bytes,
        contentType: contentType,
        fileName: fileName,
        uploading: uploading ?? this.uploading,
        problem: problem,
        fileId: fileId,
      );
}

@immutable
class EvidenceState {
  const EvidenceState({
    this.incident,
    this.closed = false,
    this.items = const [],
    this.listProblem,
    this.pending = const [],
    this.thumbnails = const {},
    this.picking = false,
    this.marking = false,
    this.pickProblem,
    this.markProblem,
  });

  /// The failed delivery whose photos the job shows.
  final DeliveryRef? incident;

  /// The server said the incident is resolved: nothing more can be added.
  final bool closed;
  final List<Evidence> items;
  final Object? listProblem;
  final List<PendingPhoto> pending;

  /// By evidence id, only for photos uploaded in this session.
  final Map<String, Uint8List> thumbnails;
  final bool picking;
  final bool marking;
  final PhotoProblem? pickProblem;
  final Object? markProblem;

  List<PendingPhoto> pendingFor(String deliveryId) => [
    for (final p in pending)
      if (p.deliveryId == deliveryId) p,
  ];

  EvidenceState copy({
    DeliveryRef? Function()? incident,
    bool? closed,
    List<Evidence>? items,
    Object? Function()? listProblem,
    List<PendingPhoto>? pending,
    Map<String, Uint8List>? thumbnails,
    bool? picking,
    bool? marking,
    PhotoProblem? Function()? pickProblem,
    Object? Function()? markProblem,
  }) => EvidenceState(
    incident: incident == null ? this.incident : incident(),
    closed: closed ?? this.closed,
    items: items ?? this.items,
    listProblem: listProblem == null ? this.listProblem : listProblem(),
    pending: pending ?? this.pending,
    thumbnails: thumbnails ?? this.thumbnails,
    picking: picking ?? this.picking,
    marking: marking ?? this.marking,
    pickProblem: pickProblem == null ? this.pickProblem : pickProblem(),
    markProblem: markProblem == null ? this.markProblem : markProblem(),
  );
}

/// The courier's photos of failed deliveries. Reporting never waits for a photo: the report goes
/// first ([reportStarted], then [reportFinished]) and the photos follow, each retried on its own.
///
/// The API lists no open incidents for a courier and a failed delivery leaves "current", so the
/// app remembers the delivery it reported until the courier closes the card. Photos are kept in
/// memory only and always carry the delivery they were taken for.
class EvidenceController extends Notifier<EvidenceState> {
  String? _courierId;

  /// A report that was sent and may or may not have been applied.
  DeliveryRef? _reporting;

  /// The delivery the camera or library is open for.
  DeliveryRef? _capture;
  DeliveryRef? _incident;
  bool _probing = false;
  int _nextPhoto = 0;

  EvidenceRepository get _repo => ref.read(evidenceRepositoryProvider);

  @override
  EvidenceState build() {
    final courierId = ref.watch(
      dutyProvider.select((d) => d.value?.courier.userId),
    );
    _courierId = courierId;
    _reporting = _capture = _incident = null;
    _probing = false;
    if (courierId != null) {
      ref.listen(jobProvider, (_, next) {
        final job = next.value;
        if (job != null && !job.busy) unawaited(_jobChanged(job));
      });
      unawaited(Future.microtask(() => _restore(courierId)));
    }
    return const EvidenceState();
  }

  /// Still the same signed-in courier after an await.
  bool _current(String? courierId) => ref.mounted && courierId == _courierId;

  Future<void> _save() {
    final courierId = _courierId;
    final empty = _reporting == null && _capture == null && _incident == null;
    return ref
        .read(evidenceStoreProvider)
        .write(
          empty || courierId == null
              ? null
              : jsonEncode({
                  'courier': courierId,
                  'reporting': _reporting?.toJson(),
                  'capture': _capture?.toJson(),
                  'incident': _incident?.toJson(),
                }),
        );
  }

  Future<void> _restore(String courierId) async {
    if (!_current(courierId)) return;
    // Read before the await: a photo the plugin holds is taken out even if this goes meanwhile.
    final picker = ref.read(photoPickerProvider);
    final raw = await ref.read(evidenceStoreProvider).read();
    // Taken out of the plugin whoever it belongs to, so it is never picked up later.
    Uint8List? lost;
    PhotoProblem? lostProblem;
    try {
      lost = await picker.retrieveLost();
    } on PhotoPickFailed catch (e) {
      lostProblem = e.problem;
    } on Object {
      lostProblem = PhotoProblem.failed;
    }
    if (!_current(courierId)) return;
    Map<String, Object?> memo = const {};
    try {
      final decoded = raw == null ? null : jsonDecode(raw);
      if (decoded is Map<String, Object?> && decoded['courier'] == courierId) {
        memo = decoded;
      }
    } on FormatException {
      // Unreadable: nothing to resume.
    }
    final capture = DeliveryRef.fromJson(memo['capture']);
    _incident ??= DeliveryRef.fromJson(memo['incident']);
    _reporting ??= DeliveryRef.fromJson(memo['reporting']);
    if (_incident != null) state = state.copy(incident: () => _incident);
    if (capture != null) {
      if (lost != null) _add(capture, lost);
      if (lostProblem != null) {
        state = state.copy(pickProblem: () => lostProblem);
      }
    }
    await _save();
    if (!_current(courierId)) return;
    final job = ref.read(jobProvider).value;
    if (job != null) await _jobChanged(job);
    if (!_current(courierId)) return;
    if (_incident != null) {
      _uploadAll(_incident!.deliveryId);
      await refresh();
    }
  }

  /// A delivery that is no longer current either became an incident or is none of ours any more.
  Future<void> _jobChanged(JobState job) async {
    final reporting = _reporting;
    final currentId = job.delivery?.deliveryId;
    if (reporting == null || reporting.deliveryId == currentId || _probing) {
      return;
    }
    final courierId = _courierId;
    _probing = true;
    try {
      // The answer to the report was lost: the list exists only if it was applied.
      final items = await _repo.list(reporting.deliveryId);
      if (!_current(courierId)) return;
      await _adopt(reporting);
      if (!_current(courierId)) return;
      state = state.copy(items: _merged(items));
    } on ApiFailure catch (failure) {
      if (!_current(courierId)) return;
      if (failure is ServerRejection && failure.code == 'INCIDENT_NOT_FOUND') {
        _reporting = null;
        _drop(reporting.deliveryId);
        await _save();
      }
      // Otherwise asked again when the job next changes.
    } finally {
      _probing = false;
    }
  }

  /// The server's list, plus anything attached while it was on its way (files are never
  /// deleted, so one the list misses is only newer than the list).
  List<Evidence> _merged(List<Evidence> listed) {
    final ids = {for (final i in listed) i.id};
    return [
      ...listed,
      for (final i in state.items)
        if (!ids.contains(i.id)) i,
    ];
  }

  /// Called as the report is sent. Never awaited by the report.
  void reportStarted(DeliveryRef delivery) {
    _reporting = delivery;
    unawaited(_save());
  }

  /// The server applied the report: show the incident and send its photos.
  Future<void> reportFinished(DeliveryRef delivery) async {
    final courierId = _courierId;
    await _adopt(delivery);
    if (_current(courierId)) await refresh();
  }

  Future<void> _adopt(DeliveryRef delivery) async {
    final previous = _incident;
    _incident = delivery;
    if (_reporting?.deliveryId == delivery.deliveryId) _reporting = null;
    if (previous?.deliveryId != delivery.deliveryId) {
      if (previous != null) _drop(previous.deliveryId);
      state = state.copy(
        incident: () => delivery,
        closed: false,
        items: const [],
        listProblem: () => null,
        markProblem: () => null,
        pickProblem: () => null,
      );
    }
    _uploadAll(delivery.deliveryId);
    await _save();
  }

  /// The courier is done with the incident card. Unsent photos are discarded.
  Future<void> dismiss() async {
    final incident = _incident;
    if (incident == null) return;
    _incident = null;
    _drop(incident.deliveryId);
    state = state.copy(incident: () => null, items: const [], closed: false);
    await _save();
  }

  Future<void> refresh() async {
    final incident = _incident;
    if (incident == null) return;
    final courierId = _courierId;
    bool stale() =>
        !_current(courierId) || _incident?.deliveryId != incident.deliveryId;
    try {
      final items = await _repo.list(incident.deliveryId);
      if (stale()) return;
      state = state.copy(items: _merged(items), listProblem: () => null);
    } on ApiFailure catch (failure) {
      if (stale()) return;
      if (failure is ServerRejection && failure.code == 'INCIDENT_NOT_FOUND') {
        await dismiss();
        return;
      }
      state = state.copy(listProblem: () => failure);
    }
  }

  /// Opens the camera or library for [delivery]. A second tap while it is open does nothing.
  Future<void> pick(DeliveryRef delivery, PhotoSource source) async {
    if (state.picking) return;
    final courierId = _courierId;
    state = state.copy(picking: true, pickProblem: () => null);
    PhotoProblem? problem;
    try {
      _capture = delivery;
      await _save();
      if (!_current(courierId)) return;
      final bytes = await ref.read(photoPickerProvider).pick(source);
      if (!_current(courierId)) return;
      if (bytes == null) {
        problem = PhotoProblem.cancelled;
      } else {
        problem = _add(delivery, bytes);
        if (problem == null &&
            _incident?.deliveryId == delivery.deliveryId &&
            !state.closed) {
          _uploadAll(delivery.deliveryId);
        }
      }
    } on PhotoPickFailed catch (e) {
      problem = e.problem;
    } on Object {
      problem = PhotoProblem.failed;
    } finally {
      if (_current(courierId)) {
        _capture = null;
        state = state.copy(picking: false, pickProblem: () => problem);
        await _save();
      }
    }
  }

  PhotoProblem? _add(DeliveryRef delivery, Uint8List bytes) {
    final type = sniffPhotoType(bytes);
    final problem = type == null
        ? PhotoProblem.unsupportedType
        : bytes.length > maxPhotoBytes
        ? PhotoProblem.tooLarge
        : null;
    if (problem != null) {
      state = state.copy(pickProblem: () => problem);
      return problem;
    }
    final now = DateTime.now();
    String two(int n) => n.toString().padLeft(2, '0');
    final stamp =
        '${now.year}${two(now.month)}${two(now.day)}-'
        '${two(now.hour)}${two(now.minute)}${two(now.second)}';
    final number = ++_nextPhoto;
    state = state.copy(
      pending: [
        ...state.pending,
        PendingPhoto(
          localId: '$number',
          deliveryId: delivery.deliveryId,
          bytes: bytes,
          contentType: type!,
          fileName:
              'photo-$stamp-$number.${type == 'image/png' ? 'png' : 'jpg'}',
        ),
      ],
    );
    return null;
  }

  void _drop(String deliveryId) {
    state = state.copy(
      pending: [
        for (final p in state.pending)
          if (p.deliveryId != deliveryId) p,
      ],
    );
  }

  /// Removes a photo that was never sent.
  void discard(String localId) {
    state = state.copy(
      pending: [
        for (final p in state.pending)
          if (p.localId != localId || p.uploading) p,
      ],
    );
  }

  void _uploadAll(String deliveryId) {
    for (final p in state.pendingFor(deliveryId)) {
      if (p.problem == null) unawaited(upload(p.localId));
    }
  }

  PendingPhoto? _find(String localId) =>
      state.pending.where((p) => p.localId == localId).firstOrNull;

  void _put(PendingPhoto photo) {
    state = state.copy(
      pending: [
        for (final p in state.pending) p.localId == photo.localId ? photo : p,
      ],
    );
  }

  /// Sends one photo (also "retry"). It never reports the failure again.
  Future<void> upload(String localId) async {
    final found = _find(localId);
    if (found == null ||
        found.uploading ||
        found.deliveryId != _incident?.deliveryId) {
      return;
    }
    final courierId = _courierId;
    var photo = found.copy(uploading: true, fileId: found.fileId);
    _put(photo);
    try {
      var fileId = photo.fileId;
      if (fileId == null) {
        fileId = await _repo.upload(
          photo.bytes,
          contentType: photo.contentType,
          fileName: photo.fileName,
        );
        if (!_current(courierId) || _find(localId) == null) return;
        photo = photo.copy(fileId: fileId);
        _put(photo);
      }
      final item = await _repo.attach(photo.deliveryId, fileId);
      if (!_current(courierId) || _find(localId) == null) return;
      state = state.copy(
        pending: [
          for (final p in state.pending)
            if (p.localId != localId) p,
        ],
        items: [
          for (final i in state.items)
            if (i.id != item.id) i,
          item,
        ],
        thumbnails: {...state.thumbnails, item.id: photo.bytes},
      );
    } catch (error) {
      if (!_current(courierId) || _find(localId) == null) return;
      final failure = toApiFailure(error);
      final code = failure is ServerRejection ? failure.code : null;
      if (code == 'INCIDENT_ALREADY_RESOLVED') {
        state = state.copy(closed: true);
      }
      _put(
        photo.copy(
          uploading: false,
          problem: failure,
          fileId: code == 'FILE_NOT_FOUND' ? null : photo.fileId,
        ),
      );
    }
  }

  /// Returns true when the server marked the file (the dialog closes then).
  Future<bool> markAsWrong(String evidenceId, String reason) async {
    final incident = _incident;
    if (incident == null || state.marking) return false;
    final courierId = _courierId;
    state = state.copy(marking: true, markProblem: () => null);
    try {
      final item = await _repo.supersede(
        incident.deliveryId,
        evidenceId,
        reason.trim(),
      );
      if (!_current(courierId)) return false;
      state = state.copy(
        marking: false,
        items: [for (final i in state.items) i.id == item.id ? item : i],
      );
      return true;
    } catch (error) {
      if (!_current(courierId)) return false;
      final failure = toApiFailure(error);
      final code = failure is ServerRejection ? failure.code : null;
      state = state.copy(
        marking: false,
        closed: code == 'INCIDENT_ALREADY_RESOLVED' ? true : null,
        markProblem: () => failure,
      );
      if (code == 'EVIDENCE_ALREADY_SUPERSEDED') await refresh();
      return false;
    }
  }

  void clearMarkProblem() => state = state.copy(markProblem: () => null);
}

final evidenceProvider = NotifierProvider<EvidenceController, EvidenceState>(
  EvidenceController.new,
);
