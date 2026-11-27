import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

/// Opens a URI in another app (dialler, maps). Replaced in tests.
typedef ExternalLauncher = Future<bool> Function(Uri uri);

final externalLauncherProvider = Provider<ExternalLauncher>(
  (ref) =>
      (uri) => launchUrl(uri, mode: LaunchMode.externalApplication),
);

/// The dialler with [phone] filled in; the courier presses call (no call is placed by the app).
Uri dialUri(String phone) => Uri(scheme: 'tel', path: phone);

/// The phone's own maps app at a point. No map provider is involved (D-020 has none yet); the
/// distances the app shows are straight-line estimates.
Uri mapsUri(double lat, double lng, {String? label}) {
  if (defaultTargetPlatform == TargetPlatform.iOS) {
    return Uri.https('maps.apple.com', '/', {'daddr': '$lat,$lng'});
  }
  final q = label == null ? '$lat,$lng' : '$lat,$lng($label)';
  return Uri(scheme: 'geo', path: '0,0', queryParameters: {'q': q});
}
