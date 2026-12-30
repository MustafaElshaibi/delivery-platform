/// The picker is in the shared package, where the customer app uses it too.
library;

import 'package:dp_mobile_core/photo.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

export 'package:dp_mobile_core/photo.dart';

final photoPickerProvider = Provider<PhotoPicker>((ref) => DevicePhotoPicker());
