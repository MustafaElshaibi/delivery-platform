import 'package:flutter/foundation.dart';
import 'package:geolocator/geolocator.dart';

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
  const DeviceLocationSource();

  @override
  Future<LocationFix> current() async {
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
