import 'dart:async';
import 'dart:convert';

import 'package:dp_courier/core/location/location_source.dart';
import 'package:dp_courier/features/jobs/route_map.dart';
import 'package:dp_courier/features/jobs/route_screen.dart';
import 'package:dp_courier/features/work/duty_controller.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter/services.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/courier_api.dart';

/// The way to the store and the customer on the whole screen (ADR-0053).
void main() {
  const path = '/api/v1/courier/deliveries/${CourierApi.deliveryId}/route';
  late StreamController<LocationFix> gps;
  late List<Map<String, Object?>> asked;
  late bool known;

  // East along a street for 217 m, then north for 221 m.
  Map<String, Object?> road() => {
    'distanceMeters': 440,
    'durationSeconds': 88,
    'polyline': 'c`_mAkf{qG?oKoK?',
    'attribution': '© OpenStreetMap contributors',
    'steps': [
      for (final (maneuver, modifier, street, lat, lng) in [
        ('depart', null, null, 12.7797, 45.0367),
        ('turn', 'left', 'Arwa Street', 12.7797, 45.0387),
        ('arrive', null, null, 12.7817, 45.0387),
      ])
        {
          'maneuver': maneuver,
          'modifier': modifier,
          'street': street,
          'at': {'lat': lat, 'lng': lng},
          'meters': 200,
          'seconds': 40,
        },
    ],
  };

  Future<CourierApi> open(
    WidgetTester tester, {
    String status = 'ASSIGNED',
    Locale locale = const Locale('ar'),
  }) async {
    gps = StreamController<LocationFix>.broadcast();
    addTearDown(gps.close);
    asked = [];
    final grey = base64Decode(
      'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4nGNoaGj4D8IMMAYAVvQJ/UtL6SwAAAAASUVORK5CYII=',
    );
    final (_, api, _) = await launch(
      tester,
      locale: locale,
      extra: [
        mapTileProvider.overrideWithValue((_) => _Tiles(grey)),
        routePositionsProvider.overrideWith((_) => gps.stream),
      ],
      before: (api) {
        api.availability = 'AVAILABLE';
        api.deliveryStatus = status;
        api.backend.overrides['/api/v1/maps/tiles'] = (_) => reply(
          200,
          ok({
            'enabled': true,
            'urlTemplate': 'https://tiles.test/light-ar/{z}/{x}/{y}.png',
            'styledUrlTemplate': 'https://tiles.test/{style}/{z}/{x}/{y}.png',
            'vectorStyleUrl': null,
            'searchEnabled': false,
            'attribution': '© OpenStreetMap contributors',
            'cacheTtlSeconds': null,
            'minZoom': 8,
            'maxZoom': 16,
            'bounds': null,
          }),
        );
        api.backend.overrides[path] = (r) {
          asked.add(jsonDecode(r.data as String) as Map<String, Object?>);
          final toStore = api.deliveryStatus == 'ASSIGNED';
          return reply(
            200,
            ok({
              'target': toStore ? 'STORE' : 'CUSTOMER',
              'destination': {'lat': 12.7817, 'lng': 45.0387},
              'route': known ? road() : null,
            }),
          );
        };
      },
    );
    await tester.ensureVisible(find.byKey(const Key('open-route')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('open-route')));
    await tester.pumpAndSettle();
    return api;
  }

  Future<void> at(WidgetTester tester, double lat, double lng) async {
    gps.add(LocationFix(lat, lng, DateTime.now().toUtc()));
    await tester.pumpAndSettle();
  }

  String textOf(WidgetTester tester, String key) =>
      tester.widget<Text>(find.byKey(Key(key))).data!;

  setUp(() => known = true);

  testWidgets('shows the next turn, the time and the distance as it goes', (
    tester,
  ) async {
    await open(tester);
    expect(find.text(ar.job.routeWaiting), findsOneWidget);
    expect(asked, isEmpty);

    await at(tester, 12.7797, 45.0367);
    expect(asked, [
      {'lat': 12.7797, 'lng': 45.0367},
    ]);
    expect(
      textOf(tester, 'route-turn'),
      ar.job.turn('turn', 'left', 'Arwa Street'),
    );
    expect(
      textOf(tester, 'route-eta'),
      '${ar.job.minutes(const Duration(seconds: 88))} · ${ar.job.distance(440)}',
    );
    expect(find.byType(PolylineLayer), findsOneWidget);
    // Following is close up; the whole way shows both ends.
    await tester.tap(find.byKey(const Key('route-follow')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('map-store')), findsOneWidget);
    expect(find.byKey(const Key('map-me')), findsOneWidget);

    await at(tester, 12.7807, 45.0387);
    expect(textOf(tester, 'route-turn'), ar.job.turn('arrive', null, null));
    expect(asked, hasLength(1), reason: 'the same road is not asked for again');
  });

  testWidgets('the images are those of the language and theme', (tester) async {
    await open(tester, locale: const Locale('en'));
    final layer = tester.widget<TileLayer>(find.byType(TileLayer).last);
    expect(layer.urlTemplate, 'https://tiles.test/light-en/{z}/{x}/{y}.png');
  });

  testWidgets('leaving the road asks for a new one', (tester) async {
    await open(tester);
    await at(tester, 12.7797, 45.0367);
    for (var i = 0; i < 2; i++) {
      await at(tester, 12.7780, 45.0367);
      expect(asked, hasLength(1));
    }
    await at(tester, 12.7780, 45.0367);
    expect(asked, hasLength(2));
    expect(asked.last['lat'], 12.7780);
  });

  testWidgets('without a road it says so and the maps app still opens', (
    tester,
  ) async {
    known = false;
    final api = await open(tester);
    await at(tester, 12.7797, 45.0367);
    expect(find.text(ar.job.routeNone), findsOneWidget);
    expect(find.byKey(const Key('route-eta')), findsNothing);
    await at(tester, 12.7798, 45.0367);
    expect(asked, hasLength(1), reason: 'not asked again on every fix');
    await tester.tap(find.byKey(const Key('route-external')));
    await tester.pumpAndSettle();
    expect('${api.opened.single}', contains('12.785'));
  });

  testWidgets('after pickup it leads to the customer; it closes at the end', (
    tester,
  ) async {
    final api = await open(tester, status: 'PICKED_UP');
    await at(tester, 12.7797, 45.0367);
    await tester.tap(find.byKey(const Key('route-follow')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('map-customer')), findsOneWidget);
    expect(find.text('Fatima'), findsOneWidget);
    expect(find.byKey(const Key('delivery-next')), findsOneWidget);
    // Support ended the delivery meanwhile; the next step finds that out.
    api.deliveryStatus = null;
    await tester.runAsync(realtime.connect);
    realtime.emit('delivery.status_changed', {
      'deliveryId': CourierApi.deliveryId,
    });
    await tester.pumpAndSettle();
    expect(find.byType(RouteScreen), findsNothing);
  });

  testWidgets('moving the map stops following; the button follows again', (
    tester,
  ) async {
    await open(tester);
    await at(tester, 12.7797, 45.0367);
    expect(find.byTooltip(ar.job.routeOverview), findsOneWidget);
    await tester.drag(find.byType(FlutterMap).last, const Offset(60, 0));
    await tester.pumpAndSettle();
    expect(find.byTooltip(ar.job.routeFollow), findsOneWidget);
    await tester.tap(find.byKey(const Key('route-follow')));
    await tester.pumpAndSettle();
    expect(find.byTooltip(ar.job.routeOverview), findsOneWidget);
  });

  for (final language in ['ar', 'en']) {
    testWidgets('small screen and large text without overflow ($language)', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(320, 568);
      tester.view.devicePixelRatio = 1;
      tester.platformDispatcher.textScaleFactorTestValue = 2;
      addTearDown(tester.view.reset);
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
      await open(tester, locale: Locale(language), status: 'EN_ROUTE');
      await at(tester, 12.7797, 45.0367);
      expect(tester.takeException(), isNull);
      expect(find.byKey(const Key('route-eta')), findsOneWidget);
    });
  }
}

class _Tiles extends TileProvider {
  _Tiles(this.bytes);

  final Uint8List bytes;

  @override
  ImageProvider getImage(TileCoordinates coordinates, TileLayer options) =>
      MemoryImage(bytes);
}
