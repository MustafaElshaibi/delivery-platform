import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';

enum PhotoSource { camera, gallery }

/// Why no usable photo came back.
enum PhotoProblem {
  cancelled,
  cameraDenied,
  photosDenied,
  noCamera,
  unsupportedType,
  tooLarge,
  failed,
}

class PhotoPickFailed implements Exception {
  const PhotoPickFailed(this.problem);

  final PhotoProblem problem;
}

/// The most the API takes for incident evidence (10 MiB).
const maxPhotoBytes = 10 * 1024 * 1024;

/// The type the API accepts that [bytes] really are, from their first bytes, or null. The file
/// name is not trusted: the Android resizer can keep the original extension on a JPEG.
String? sniffPhotoType(Uint8List bytes) {
  bool starts(List<int> signature) =>
      bytes.length >= signature.length &&
      listEquals(bytes.sublist(0, signature.length), signature);
  if (starts(const [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (starts(const [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return 'image/png';
  }
  return null;
}

/// The camera and the photo library. Replaced in tests.
abstract interface class PhotoPicker {
  /// The bytes of one photo, or null when the courier closed the camera or the library.
  /// Throws [PhotoPickFailed].
  Future<Uint8List?> pick(PhotoSource source);

  /// Android may kill the app while the camera is open: the photo taken then, once. Null when
  /// there is none.
  Future<Uint8List?> retrieveLost();
}

/// `image_picker`, asking for a reduced copy. With a maximum side and a quality, iOS re-encodes
/// what it cannot keep (HEIC, WebP) as JPEG and Android writes JPEG or PNG; where either hands
/// back something else, the type check on the bytes refuses it.
class DevicePhotoPicker implements PhotoPicker {
  final _picker = ImagePicker();

  static const double _maxSide = 2048;
  static const _quality = 80;

  @override
  Future<Uint8List?> pick(PhotoSource source) async {
    try {
      final file = await _picker.pickImage(
        source: source == PhotoSource.camera
            ? ImageSource.camera
            : ImageSource.gallery,
        maxWidth: _maxSide,
        maxHeight: _maxSide,
        imageQuality: _quality,
        // The location and date of a picture are not needed, so iOS is not asked for access to
        // the whole library.
        requestFullMetadata: false,
      );
      return file == null ? null : await _read(file);
    } on PlatformException catch (e) {
      throw PhotoPickFailed(_problemOf(e.code));
    }
  }

  @override
  Future<Uint8List?> retrieveLost() async {
    if (kIsWeb || defaultTargetPlatform != TargetPlatform.android) return null;
    try {
      final lost = await _picker.retrieveLostData();
      final error = lost.exception;
      if (error != null) throw PhotoPickFailed(_problemOf(error.code));
      final file = lost.file;
      return file == null ? null : await _read(file);
    } on PlatformException catch (e) {
      throw PhotoPickFailed(_problemOf(e.code));
    }
  }

  static Future<Uint8List> _read(XFile file) async {
    // Checked before reading, so a huge file is never loaded into memory.
    if (await file.length() > maxPhotoBytes) {
      throw const PhotoPickFailed(PhotoProblem.tooLarge);
    }
    return file.readAsBytes();
  }

  static PhotoProblem _problemOf(String code) => switch (code) {
    'camera_access_denied' ||
    'camera_access_restricted' => PhotoProblem.cameraDenied,
    'photo_access_denied' ||
    'photo_access_restricted' => PhotoProblem.photosDenied,
    'no_available_camera' => PhotoProblem.noCamera,
    _ => PhotoProblem.failed,
  };
}

final photoPickerProvider = Provider<PhotoPicker>((ref) => DevicePhotoPicker());
