import 'dart:convert';

import 'package:dp_courier/features/jobs/route_map.dart';
import 'package:dp_mobile_core/map.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter/services.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/courier_api.dart';

/// T-MOBILE-012: the store and the customer on a small map in the active delivery.
void main() {
  Future<void> open(
    WidgetTester tester, {
    bool enabled = true,
    bool fail = false,
    double south = 12.7,
    Locale locale = const Locale('ar'),
  }) async {
    final grey = base64Decode(
      'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4nGNoaGj4D8IMMAYAVvQJ/UtL6SwAAAAASUVORK5CYII=',
    );
    await launch(
      tester,
      locale: locale,
      extra: [mapTileProvider.overrideWithValue((_) => _Tiles(grey))],
      before: (api) {
        api.availability = 'AVAILABLE';
        api.deliveryStatus = 'ASSIGNED';
        api.backend.overrides['/api/v1/maps/tiles'] = (_) => fail
            ? reply(500, failure('INTERNAL_ERROR'))
            : reply(
                200,
                ok({
                  'enabled': enabled,
                  'urlTemplate': enabled
                      ? 'https://tiles.test/{z}/{x}/{y}.png'
                      : null,
                  'attribution': enabled
                      ? '© OpenStreetMap contributors'
                      : null,
                  'styledUrlTemplate': null,
                  'vectorStyleUrl': null,
                  'searchEnabled': false,
                  'cacheTtlSeconds': null,
                  'minZoom': enabled ? 8 : null,
                  'maxZoom': enabled ? 16 : null,
                  'bounds': enabled
                      ? {
                          'west': 44.75,
                          'south': south,
                          'east': 45.25,
                          'north': 13.05,
                        }
                      : null,
                }),
              );
      },
    );
  }

  testWidgets('shows the store and the customer inside the map', (
    tester,
  ) async {
    await open(tester);
    await tester.ensureVisible(find.byType(TileMap));
    await tester.pump();
    final map = tester.getRect(find.byType(TileMap));
    for (final key in ['map-store', 'map-customer']) {
      expect(map.contains(tester.getCenter(find.byKey(Key(key)))), isTrue);
    }
    expect(find.text('© OpenStreetMap contributors'), findsOneWidget);
    expect(find.bySemanticsLabel(ar.job.routeMapLabel), findsOneWidget);
  });

  for (final (name, enabled, fail, south) in [
    ('off', false, false, 12.7),
    ('unreachable', true, true, 12.7),
    ('of another area', true, false, 12.95),
  ]) {
    testWidgets('no map when the tile source is $name', (tester) async {
      await open(tester, enabled: enabled, fail: fail, south: south);
      expect(find.byKey(const Key('delivery-card')), findsOneWidget);
      expect(find.byType(FlutterMap), findsNothing);
      expect(find.text(ar.job.navigate), findsNWidgets(2));
    });
  }

  for (final language in ['ar', 'en']) {
    testWidgets('small screen and large text without overflow ($language)', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(320, 568);
      tester.view.devicePixelRatio = 1;
      tester.platformDispatcher.textScaleFactorTestValue = 2;
      addTearDown(tester.view.reset);
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
      await open(tester, locale: Locale(language));
      expect(find.byType(TileMap), findsOneWidget);
      expect(tester.takeException(), isNull);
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
