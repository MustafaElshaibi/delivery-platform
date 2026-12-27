import 'dart:math';

import 'package:latlong2/latlong.dart';

/// Reads an encoded polyline of precision 5, as the API sends routes.
List<LatLng> decodePolyline(String encoded) {
  final points = <LatLng>[];
  var i = 0;
  var lat = 0;
  var lng = 0;
  int next() {
    var result = 0;
    var shift = 0;
    int chunk;
    do {
      chunk = encoded.codeUnitAt(i++) - 63;
      result |= (chunk & 0x1f) << shift;
      shift += 5;
    } while (chunk >= 0x20 && i < encoded.length);
    return result.isOdd ? ~(result >> 1) : result >> 1;
  }

  while (i < encoded.length) {
    lat += next();
    if (i >= encoded.length) break; // cut short: keep the whole points
    lng += next();
    points.add(LatLng(lat / 1e5, lng / 1e5));
  }
  return points;
}

/// One thing to do on the way, in OSRM's words (`turn`, `roundabout`, `arrive`…).
class RoadStep {
  const RoadStep({
    required this.maneuver,
    required this.modifier,
    required this.street,
    required this.at,
  });

  final String maneuver;
  final String? modifier;
  final String? street;
  final LatLng at;
}

/// Where someone is on a [RoadRoute].
class RouteProgress {
  const RouteProgress({
    required this.along,
    required this.offBy,
    required this.point,
    required this.remainingMeters,
    required this.remaining,
    required this.nextStep,
    required this.metersToNextStep,
    required this.lineAhead,
  });

  /// Metres of the line already behind.
  final double along;

  /// Metres between the position and the line.
  final double offBy;

  /// The nearest place on the line.
  final LatLng point;
  final double remainingMeters;

  /// Null when the route has no time (on foot, by bicycle).
  final Duration? remaining;
  final RoadStep? nextStep;
  final double? metersToNextStep;

  /// What is left of the line, from [point].
  final List<LatLng> lineAhead;
}

/// A route along the roads and the arithmetic of following it. Distances are for guidance only:
/// nothing is charged or paid by them (D-020).
class RoadRoute {
  RoadRoute({
    required this.points,
    required this.meters,
    required this.duration,
    this.steps = const [],
  }) : assert(points.length > 1, 'a route has at least two points') {
    for (var i = 1; i < points.length; i++) {
      _until.add(_until.last + _meters(points[i - 1], points[i]));
    }
    // Steps come in order, so each is looked for from the one before.
    var from = 0.0;
    for (final step in steps) {
      final found = step.maneuver == 'arrive'
          ? _until.last
          : _nearest(step.at, from, double.infinity).along;
      _stepAt.add(from = max(from, found));
    }
  }

  final List<LatLng> points;
  final double meters;
  final Duration? duration;
  final List<RoadStep> steps;

  final _until = <double>[0];
  final _stepAt = <double>[];

  /// A step this close is being done, so the one after it is announced.
  static const _doing = 12.0;

  static double _meters(LatLng a, LatLng b) {
    final p = _flat(a, b);
    return sqrt(p.x * p.x + p.y * p.y);
  }

  /// [p] in metres east and north of [origin]; exact enough within a city.
  static ({double x, double y}) _flat(LatLng origin, LatLng p) => (
    x:
        (p.longitude - origin.longitude) *
        111320 *
        cos(origin.latitude * pi / 180),
    y: (p.latitude - origin.latitude) * 110574,
  );

  ({double along, double offBy, LatLng point, int segment}) _nearest(
    LatLng at,
    double from,
    double to,
  ) {
    var best = (
      along: from,
      offBy: double.infinity,
      point: points.first,
      segment: 0,
    );
    for (var i = 0; i < points.length - 1; i++) {
      if (_until[i + 1] < from || _until[i] > to) continue;
      final a = _flat(at, points[i]);
      final b = _flat(at, points[i + 1]);
      final dx = b.x - a.x;
      final dy = b.y - a.y;
      final length = dx * dx + dy * dy;
      // Inside a long segment only its part between [from] and [to] counts.
      final own = _until[i + 1] - _until[i];
      final low = own == 0 ? 0.0 : ((from - _until[i]) / own).clamp(0.0, 1.0);
      final high = own == 0 ? 0.0 : ((to - _until[i]) / own).clamp(0.0, 1.0);
      final t = length == 0
          ? 0.0
          : (-(a.x * dx + a.y * dy) / length).clamp(low, high);
      final x = a.x + t * dx;
      final y = a.y + t * dy;
      final off = sqrt(x * x + y * y);
      // Equally near on two passes: the first one, whatever the rounding says.
      if (off < best.offBy - 0.01) {
        final p = points[i];
        final q = points[i + 1];
        best = (
          along: _until[i] + t * (_until[i + 1] - _until[i]),
          offBy: off,
          point: LatLng(
            p.latitude + t * (q.latitude - p.latitude),
            p.longitude + t * (q.longitude - p.longitude),
          ),
          segment: i,
        );
      }
    }
    return best;
  }

  /// Where [at] is on the route. [previous] keeps it on the right pass of a road the route uses
  /// twice: a place near the last one is preferred.
  RouteProgress progress(LatLng at, {RouteProgress? previous}) {
    var found = previous == null
        ? _nearest(at, 0, double.infinity)
        : _nearest(at, previous.along - 60, previous.along + 600);
    if (previous != null && found.offBy > 50) {
      found = _nearest(at, 0, double.infinity);
    }
    final length = _until.last;
    final left = length == 0 ? 0.0 : (length - found.along) / length;
    final next = _stepAt.indexWhere((s) => s > found.along + _doing);
    // Close to the end every step is behind: arriving stays the thing to do.
    final step = next >= 0 ? next : steps.length - 1;
    return RouteProgress(
      along: found.along,
      offBy: found.offBy,
      point: found.point,
      remainingMeters: meters * left,
      remaining: duration == null ? null : duration! * left,
      nextStep: step < 0 ? null : steps[step],
      metersToNextStep: step < 0
          ? null
          : max(0, _stepAt[step] - found.along).toDouble(),
      lineAhead: [found.point, ...points.skip(found.segment + 1)],
    );
  }
}

/// Decides when a courier has left the route: several positions in a row away from it, and not
/// more often than every [retry], so one bad fix asks for nothing.
class OffRouteWatch {
  OffRouteWatch({
    this.limitMeters = 50,
    this.fixes = 3,
    this.retry = const Duration(seconds: 10),
  });

  final double limitMeters;
  final int fixes;
  final Duration retry;

  int _away = 0;
  DateTime? _asked;

  /// True when a new route should be asked for now.
  bool leftRoute(double offBy, DateTime now) {
    _away = offBy > limitMeters ? _away + 1 : 0;
    if (_away < fixes) return false;
    if (_asked != null && now.difference(_asked!) < retry) return false;
    _asked = now;
    _away = 0;
    return true;
  }
}
