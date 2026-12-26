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
/// An address may also be chosen on a map when a tile provider is on (`GET /maps/tiles`), which
/// needs no location permission; public OSM tiles stay forbidden (D-020).
abstract interface class LocationSource {
  Future<GeoPoint> current();

  /// Roughly where the device is, only if the customer already allowed it: never asks, and is
  /// null when it cannot tell. For hints, not for a delivery point.
  Future<GeoPoint?> currentIfAllowed();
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

  @override
  Future<GeoPoint?> currentIfAllowed() async {
    try {
      final permission = await Geolocator.checkPermission();
      if (permission != LocationPermission.always &&
              permission != LocationPermission.whileInUse ||
          !await Geolocator.isLocationServiceEnabled()) {
        return null;
      }
      final p = await Geolocator.getCurrentPosition(
        locationSettings: const LocationSettings(
          accuracy: LocationAccuracy.medium,
          timeLimit: Duration(seconds: 10),
        ),
      );
      return GeoPoint(p.latitude, p.longitude);
    } on Exception {
      return null;
    }
  }
}

/// Debug builds only: a point inside the Aden development zone (the seed's Crater area), so the
/// app can be tried from anywhere. Never offered in release builds.
const developmentLocation = GeoPoint(12.7797, 45.0367);
