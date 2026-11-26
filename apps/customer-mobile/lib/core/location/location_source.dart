import 'package:flutter/foundation.dart';
import 'package:geolocator/geolocator.dart';

/// A point on the map, in degrees (WGS 84).
@immutable
class GeoPoint {
  const GeoPoint(this.lat, this.lng);

  final double lat;
  final double lng;

  @override
  bool operator ==(Object other) =>
      other is GeoPoint && other.lat == lat && other.lng == lng;

  @override
  int get hashCode => Object.hash(lat, lng);
}

/// Why the device could not give a location.
enum LocationProblem { servicesOff, denied, deniedForever, unavailable }

class LocationUnavailable implements Exception {
  const LocationUnavailable(this.problem);
  final LocationProblem problem;
}

/// Where the customer is now. The device GPS in the app; a fixed point in tests.
///
/// There is no map picker: D-020 has no tile provider yet and forbids public OSM tiles, so an
/// address is the device location plus a landmark description the courier can follow.
abstract interface class LocationSource {
  Future<GeoPoint> current();
}

class DeviceLocationSource implements LocationSource {
  const DeviceLocationSource();

  @override
  Future<GeoPoint> current() async {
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
      return GeoPoint(p.latitude, p.longitude);
    } on Exception {
      throw const LocationUnavailable(LocationProblem.unavailable);
    }
  }
}

/// Debug builds only: a point inside the Aden development zone (the seed's Crater area), so the
/// app can be tried from anywhere. Never offered in release builds.
const developmentLocation = GeoPoint(12.7797, 45.0367);
