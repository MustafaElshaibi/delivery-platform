import 'dart:convert';

import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/map.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:latlong2/latlong.dart';
import 'package:material_ui/material_ui.dart';

const _aden = LatLng(12.78, 45.03);
const _sanaa = LatLng(15.35, 44.2);

MapTilesDto _tiles({
  bool enabled = true,
  String? pictures = 'https://tiles.test/{z}/{x}/{y}.png',
  String? vector = 'https://tiles.test/wide/streets-{style}.json',
}) => MapTilesDto.fromJson({
  'enabled': enabled,
  'urlTemplate': pictures,
  'styledUrlTemplate': null,
  'vectorStyleUrl': vector,
  'attribution': '© OpenStreetMap contributors',
  'cacheTtlSeconds': null,
  'minZoom': 8,
  'maxZoom': 16,
  'bounds': {'west': 44.6, 'south': 12.7, 'east': 45.25, 'north': 13.85},
  'searchEnabled': false,
});

class _FakeVectorMap extends VectorMap {
  _FakeVectorMap({this.works = true});

  bool works;
  final asked = <String>[];
  late VoidCallback drawn, broken, gap;

  @override
  Future<String?> style(String address) async {
    asked.add(address);
    return works ? address : null;
  }

  @override
  Widget layer({
    required String style,
    required Color ground,
    required VoidCallback onDrawn,
    required VoidCallback onBroken,
    required VoidCallback onGap,
  }) {
    drawn = onDrawn;
    broken = onBroken;
    gap = onGap;
    return Text(style, key: const Key('vector'));
  }
}

void main() {
  group('resolveStyle', () {
    final address = Uri.parse('https://files.test/map-tiles/w1/streets.json');

    test('makes relative links whole and keeps the font pattern', () {
      final style = jsonDecode(
        resolveStyle(
          jsonEncode({
            'glyphs': 'fonts/{fontstack}/{range}.pbf',
            'sources': {
              'city': {'type': 'vector', 'url': 'pmtiles://city.pmtiles'},
              'other': {'type': 'vector', 'url': 'https://x.test/a'},
            },
            'layers': <Object>[],
          }),
          address,
        )!,
      ) as Map<String, dynamic>;
      expect(
        style['glyphs'],
        'https://files.test/map-tiles/w1/fonts/{fontstack}/{range}.pbf',
      );
      final sources = style['sources'] as Map<String, dynamic>;
      expect(
        (sources['city'] as Map)['url'],
        'pmtiles://https://files.test/map-tiles/w1/city.pmtiles',
      );
      expect((sources['other'] as Map)['url'], 'https://x.test/a');
    });

    test('refuses what is not a style', () {
      for (final body in ['<html>', '[]', '{}', '{"layers":1}']) {
        expect(resolveStyle(body, address), isNull, reason: body);
      }
    });
  });

  test('a vector map reaches beyond the area of the pictures', () {
    expect(insideTiles(_tiles(), _sanaa), isTrue);
    expect(insideTiles(_tiles(vector: null), _sanaa), isFalse);
    expect(hasTiles(_tiles(pictures: null)), isTrue);
    expect(hasTiles(_tiles(pictures: null, vector: null)), isFalse);
    expect(hasTiles(_tiles(enabled: false)), isFalse);
  });

  group('TileMap', () {
    late MapController controller;
    late int failures;

    Future<void> show(
      WidgetTester tester,
      _FakeVectorMap vector, {
      MapTilesDto? tiles,
      LatLng at = _sanaa,
      Locale locale = const Locale('ar'),
      Brightness brightness = Brightness.light,
    }) async {
      await tester.pumpWidget(
        MaterialApp(
          theme: ThemeData(brightness: brightness),
          themeAnimationDuration: Duration.zero,
          home: Localizations(
            locale: locale,
            delegates: const [
              DefaultWidgetsLocalizations.delegate,
              DefaultMaterialLocalizations.delegate,
            ],
            child: TileMap(
              tiles: tiles ?? _tiles(),
              tileProvider: (_) => _NoTiles(),
              packageName: 'test',
              controller: controller,
              initialCenter: at,
              keepInArea: true,
              interaction: const InteractionOptions(),
              onTileFailure: () => failures++,
              vectorMap: vector,
            ),
          ),
        ),
      );
      await tester.pump();
      await tester.pump();
    }

    setUp(() {
      controller = MapController();
      failures = 0;
    });

    testWidgets('draws the vector map and moves outside the pictures', (
      tester,
    ) async {
      final vector = _FakeVectorMap();
      await show(tester, vector);
      expect(
        find.text('https://tiles.test/wide/streets-light-ar.json'),
        findsOneWidget,
      );
      expect(find.byType(TileLayer), findsNothing);
      expect(find.byKey(const Key('map-attribution')), findsOneWidget);
      expect(controller.camera.center, _sanaa);
      vector.drawn();
      controller.move(const LatLng(51.5, -0.12), 4);
      expect(controller.camera.center.latitude, closeTo(51.5, 0.001));
      expect(controller.camera.zoom, 4);
      await tester.pump(const Duration(seconds: 30));
      expect(find.byKey(const Key('vector')), findsOneWidget);
      expect(failures, 0);
    });

    testWidgets('takes the style of the language and theme, and follows them', (
      tester,
    ) async {
      final vector = _FakeVectorMap();
      await show(tester, vector);
      vector.drawn();
      await show(
        tester,
        vector,
        locale: const Locale('en'),
        brightness: Brightness.dark,
      );
      expect(vector.asked, [
        'https://tiles.test/wide/streets-light-ar.json',
        'https://tiles.test/wide/streets-dark-en.json',
      ]);
      expect(find.text(vector.asked.last), findsOneWidget);
    });

    testWidgets('without its style the pictures are shown', (tester) async {
      await show(tester, _FakeVectorMap(works: false), at: _aden);
      expect(find.byType(TileLayer), findsOneWidget);
      expect(find.byKey(const Key('vector')), findsNothing);
      expect(failures, 0);
      controller.move(_sanaa, 12);
      expect(failures, 1);
    });

    testWidgets('a place the pictures do not have is said', (tester) async {
      await show(tester, _FakeVectorMap(works: false));
      expect(failures, 1);
    });

    testWidgets('an engine that never starts gives way to the pictures', (
      tester,
    ) async {
      await show(tester, _FakeVectorMap(), at: _aden);
      expect(find.byKey(const Key('vector')), findsOneWidget);
      await tester.pump(const Duration(seconds: 11));
      expect(find.byType(TileLayer), findsOneWidget);
    });

    testWidgets('a broken engine gives way, a gap is only reported', (
      tester,
    ) async {
      final vector = _FakeVectorMap();
      await show(tester, vector, at: _aden);
      vector.drawn();
      vector.gap();
      await tester.pump();
      expect(failures, 1);
      expect(find.byKey(const Key('vector')), findsOneWidget);
      vector.broken();
      await tester.pump();
      await tester.pump();
      expect(find.byType(TileLayer), findsOneWidget);
    });

    testWidgets('without a vector map it stays inside the pictures', (
      tester,
    ) async {
      final vector = _FakeVectorMap();
      await show(tester, vector, tiles: _tiles(vector: null), at: _aden);
      expect(vector.asked, isEmpty);
      expect(find.byType(TileLayer), findsOneWidget);
      controller.move(const LatLng(51.5, -0.12), 10);
      final box = tileArea(_tiles())!;
      expect(controller.camera.center, box.northWest);
    });
  });
}

class _NoTiles extends TileProvider {
  @override
  ImageProvider getImage(TileCoordinates coordinates, TileLayer options) =>
      MemoryImage(TileProvider.transparentImage);
}
