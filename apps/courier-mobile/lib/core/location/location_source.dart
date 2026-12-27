import 'package:flutter/foundation.dart';
import 'package:geolocator/geolocator.dart';

import 'duty_keep_alive.dart';

/// One position from the device, with the time the device took it (sent as `recordedAt`; the
/// server allows 30 s of clock skew and ignores fixes older than 2 minutes, D-008).
@immutable
class LocationFix {
  const LocationFix(this.lat, this.lng, this.recordedAt);

  final double lat;
  final double lng;
  final DateTime recordedAt;
}

/// Why the device could not give a location.
enum LocationProblem { servicesOff, denied, deniedForever, unavailable }

class LocationUnavailable implements Exception {
  const LocationUnavailable(this.problem);
  final LocationProblem problem;
}

/// Where the courier is now. The device GPS in the app; scripted in tests.
abstract interface class LocationSource {
  Future<LocationFix> current();
}

/// Foreground location only (when the app is open). Background sharing is T-MOBILE-007.
class DeviceLocationSource implements LocationSource {
  const DeviceLocationSource({this.keepAlive});

  /// While on duty the keep-alive stream already tracks the position; a fix from it that is less
  /// than 30 s old is used instead of asking the GPS again (also in the background).
  final DutyKeepAlive? keepAlive;

  @override
  Future<LocationFix> current() async {
    final streamed = keepAlive?.latest;
    if (streamed != null &&
        DateTime.now().toUtc().difference(streamed.recordedAt) <
            const Duration(seconds: 30)) {
      return streamed;
    }
    if (!await Geolocator.isLocationServiceEnabled()) {
      throw const LocationUnavailable(LocationProblem.servicesOff);
    }
    var permission = await Geolocator.checkPermission();
    if (permission == LocationPermission.denied) {
      permission = await Geolocator.requestPermission();
    }
    if (permission == LocationPermission.denied) {
      throw const LocationUnavailable(LocationProblem.denied);
    }
    if (permission == LocationPermission.deniedForever) {
      throw const LocationUnavailable(LocationProblem.deniedForever);
    }
    try {
      final p = await Geolocator.getCurrentPosition(
        locationSettings: const LocationSettings(
          accuracy: LocationAccuracy.high,
          timeLimit: Duration(seconds: 20),
        ),
      );
      return LocationFix(p.latitude, p.longitude, p.timestamp.toUtc());
    } on Exception {
      throw const LocationUnavailable(LocationProblem.unavailable);
    }
  }
}

/// Positions while the courier follows a route on the screen. The on-duty stream gives one every
/// 10 seconds, which is too slow for a turn, so this asks the GPS itself, only while listened to.
/// A failed reading is skipped: the next one follows.
Stream<LocationFix> followDevice({
  Duration every = const Duration(seconds: 2),
}) async* {
  while (true) {
    LocationFix? fix;
    try {
      final p = await Geolocator.getCurrentPosition(
        locationSettings: const LocationSettings(
          accuracy: LocationAccuracy.bestForNavigation,
          timeLimit: Duration(seconds: 10),
        ),
      );
      fix = LocationFix(p.latitude, p.longitude, p.timestamp.toUtc());
    } on Exception {
      // No permission or no signal now; the last position stays on the map.
    }
    if (fix != null) yield fix;
    await Future<void>.delayed(every);
  }
}

/// DEBUG BUILDS ONLY. A fixed point in Aden (Crater), about 150 m from the development demo store
/// (`demo:store`), so a phone anywhere can be offered demo deliveries. The UI offers it only when
/// `kDebugMode`; release builds always use the device GPS.
class DevelopmentLocationSource implements LocationSource {
  const DevelopmentLocationSource();

  static const lat = 12.786;
  static const lng = 45.031;

  @override
  Future<LocationFix> current() async =>
      LocationFix(lat, lng, DateTime.now().toUtc());
}
