import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:latlong2/latlong.dart';

import '../../core/location/location_source.dart';
import '../shop_providers.dart';

/// Beyond this an address is "far from where you are" (T-MOBILE-012). Ordering for another
/// place is normal, so it is only a hint and never stops anything.
const farAwayMeters = 2000;

/// Where the device is, if the customer already allowed it; null otherwise. It stays on the
/// phone: it is compared here and not sent.
final hereProvider = FutureProvider.autoDispose<GeoPoint?>(
  (ref) => ref.watch(locationSourceProvider).currentIfAllowed(),
  retry: noRetry,
);

/// Whether [point] is far from [here], in a straight line. False while the place is unknown.
bool isFarAway(GeoPoint? here, GeoPoint point) =>
    here != null &&
    const Distance().distance(
          LatLng(here.lat, here.lng),
          LatLng(point.lat, point.lng),
        ) >
        farAwayMeters;
