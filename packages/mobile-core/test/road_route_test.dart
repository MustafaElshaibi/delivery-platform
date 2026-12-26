import 'package:dp_mobile_core/map.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:latlong2/latlong.dart' show LatLng;

/// Following a route along the roads (ADR-0052).
void main() {
  // About 217 m east, then 221 m north.
  final route = RoadRoute(
    points: decodePolyline('c`_mAkf{qG?oKoK?'),
    meters: 440,
    duration: const Duration(seconds: 88),
    steps: const [
      RoadStep(
        maneuver: 'depart',
        modifier: null,
        street: null,
        at: LatLng(12.7797, 45.0367),
      ),
      RoadStep(
        maneuver: 'turn',
        modifier: 'left',
        street: 'Arwa Street',
        at: LatLng(12.7797, 45.0387),
      ),
      RoadStep(
        maneuver: 'arrive',
        modifier: null,
        street: null,
        at: LatLng(12.7817, 45.0387),
      ),
    ],
  );

  test('reads the polyline', () {
    expect(route.points, const [
      LatLng(12.7797, 45.0367),
      LatLng(12.7797, 45.0387),
      LatLng(12.7817, 45.0387),
    ]);
    // Google's published example.
    expect(decodePolyline(r'_p~iF~ps|U_ulLnnqC_mqNvxq`@'), const [
      LatLng(38.5, -120.2),
      LatLng(40.7, -120.95),
      LatLng(43.252, -126.453),
    ]);
    expect(decodePolyline(''), isEmpty);
    expect(decodePolyline('_p~iF'), isEmpty);
  });

  test('half way along the first street: what is left, and the next turn', () {
    // 10 m beside the road, as a GPS is.
    final p = route.progress(const LatLng(12.77979, 45.0377));
    expect(p.offBy, closeTo(10, 1));
    expect(p.point.latitude, closeTo(12.7797, 1e-6));
    expect(p.along, closeTo(108.6, 1));
    expect(p.remainingMeters, closeTo(331, 3));
    expect(p.remaining!.inSeconds, closeTo(66, 1));
    expect(p.nextStep!.street, 'Arwa Street');
    expect(p.metersToNextStep, closeTo(108.6, 1));
    expect(p.lineAhead, hasLength(3));
  });

  test('past the turn and at the door, arriving is what is left', () {
    final after = route.progress(const LatLng(12.7800, 45.0387));
    expect(after.nextStep!.maneuver, 'arrive');
    final there = route.progress(const LatLng(12.7817, 45.0387));
    expect(there.nextStep!.maneuver, 'arrive');
    expect(there.metersToNextStep, closeTo(0, 1));
    expect(there.remainingMeters, closeTo(0, 1));
  });

  test('on a road used both ways, turning round is the way back', () {
    final outAndBack = RoadRoute(
      points: const [
        LatLng(12.78, 45.030),
        LatLng(12.78, 45.040),
        LatLng(12.78, 45.030),
      ],
      meters: 2170,
      duration: null,
    );
    final back = outAndBack.progress(
      const LatLng(12.78, 45.0385),
      previous: outAndBack.progress(const LatLng(12.78, 45.0399)),
    );
    expect(back.along, closeTo(1248, 5));
    expect(back.remainingMeters, closeTo(923, 5));
    // Far along the way out, the same place is still the way out.
    final p = outAndBack.progress(
      const LatLng(12.78, 45.0385),
      previous: outAndBack.progress(const LatLng(12.78, 45.0380)),
    );
    expect(p.along, closeTo(922, 5));
    expect(p.remaining, isNull);
    expect(p.nextStep, isNull);
  });

  test(
    'a new route is asked for after three fixes off it, then not at once',
    () {
      final watch = OffRouteWatch();
      final t = DateTime.utc(2026);
      DateTime at(int s) => t.add(Duration(seconds: s));
      expect(watch.leftRoute(80, at(0)), isFalse);
      expect(watch.leftRoute(80, at(2)), isFalse);
      expect(watch.leftRoute(20, at(4)), isFalse, reason: 'back on the road');
      expect(watch.leftRoute(80, at(6)), isFalse);
      expect(watch.leftRoute(80, at(8)), isFalse);
      expect(watch.leftRoute(80, at(10)), isTrue);
      for (var s = 12; s < 20; s += 2) {
        expect(watch.leftRoute(80, at(s)), isFalse);
      }
      expect(watch.leftRoute(80, at(20)), isTrue);
    },
  );

  test('every icon can be drawn inside its 24 by 24 grid', () {
    for (final icon in MapIcon.values) {
      final box = iconPath(icon).getBounds();
      expect(const Rect.fromLTWH(0, 0, 24, 24).contains(box.topLeft), isTrue);
      expect(box.right, lessThanOrEqualTo(24), reason: icon.name);
      expect(box.bottom, lessThanOrEqualTo(24), reason: icon.name);
      expect(box.width, greaterThan(5), reason: icon.name);
    }
  });

  testWidgets('a marker glides to its next place, or stands still if asked', (
    tester,
  ) async {
    late LatLng shown;
    Widget at(double lat, {bool still = false}) => MediaQuery(
      data: MediaQueryData(disableAnimations: still),
      child: GlidingPoint(
        point: LatLng(lat, 45),
        builder: (_, p) {
          shown = p;
          return const SizedBox();
        },
      ),
    );
    await tester.pumpWidget(at(12.78));
    await tester.pumpWidget(at(12.782));
    await tester.pump(const Duration(milliseconds: 450));
    expect(shown.latitude, closeTo(12.781, 0.0003));
    await tester.pumpAndSettle();
    expect(shown.latitude, 12.782);
    await tester.pumpWidget(at(12.785, still: true));
    expect(shown.latitude, 12.785);
  });
}
