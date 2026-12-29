import 'dart:convert';
import 'dart:io';

import 'package:dp_customer/app.dart';
import 'package:dp_customer/core/location/location_source.dart';
import 'package:dp_customer/core/routing/gate.dart';
import 'package:dp_customer/core/routing/router.dart';
import 'package:dp_customer/shared/map/base_map.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter/services.dart';
import 'package:flutter_map/flutter_map.dart';
// The size cap is readable only on the implementation.
// ignore: implementation_imports
import 'package:flutter_map/src/layer/tile_layer/tile_provider/network/caching/built_in/impl/native/native.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/harness.dart';
import 'support/shop_api.dart';

/// T-MOBILE-009: the delivery address chosen on a map, only when a tile provider is on.
void main() {
  /// A 2x2 grey tile, so no test touches the network.
  final grey = base64Decode(
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4nGNoaGj4D8IMMAYAVvQJ/UtL6SwAAAAASUVORK5CYII=',
  );
  const bounds = {'west': 44.75, 'south': 12.7, 'east': 45.25, 'north': 13.05};
  const gps = GeoPoint(12.81, 45.01);
  const addressPoint = {'lat': 12.7797, 'lng': 45.0367};
  const attribution = '© OpenStreetMap contributors, Protomaps';

  Future<FakeBackend> open(
    WidgetTester tester, {
    bool tiles = true,
    bool tilesFail = false,
    bool search = false,
    bool realTileClient = false,
    String? vectorStyle,
    bool withAddress = true,
    Map<String, Object?>? area = bounds,
    Map<String, Object?> addressAt = addressPoint,
    FixedLocation? location,
    Locale? locale = const Locale('ar'),
    void Function(FakeBackend backend)? before,
  }) async {
    final backend = FakeBackend(refreshDelay: Duration.zero);
    final api = ShopApi(backend, withAddress: false);
    if (withAddress) {
      api.addresses.add(
        ShopApi.address('addr-1', 'Home', isDefault: true, location: addressAt),
      );
    }
    backend.overrides['/api/v1/maps/tiles'] = (_) => tilesFail
        ? reply(500, failure('INTERNAL_ERROR'))
        : reply(
            200,
            ok({
              'enabled': tiles,
              'urlTemplate': tiles
                  ? 'https://tiles.test/{z}/{x}/{y}.png'
                  : null,
              'attribution': tiles ? attribution : null,
              'styledUrlTemplate': null,
              'vectorStyleUrl': vectorStyle,
              'searchEnabled': search,
              'cacheTtlSeconds': null,
              'minZoom': tiles ? 8 : null,
              'maxZoom': tiles ? 16 : null,
              'bounds': tiles ? area : null,
            }),
          );
    before?.call(backend);
    final overrides = <Override>[
      if (!realTileClient)
        mapTileProvider.overrideWithValue((_) => _Tiles(grey)),
    ];
    await launch(
      tester,
      backend: backend,
      store: signedInStore(),
      location: location ?? FixedLocation(gps),
      locale: locale,
      overrides: overrides,
    );
    ProviderScope.containerOf(tester.element(find.byType(CustomerApp)))
        .read(routerProvider)
        .go(Routes.newAddress);
    await settle(tester);
    return backend;
  }

  Future<void> tap(WidgetTester tester, String key) async {
    await tester.ensureVisible(find.byKey(Key(key)));
    await tester.pump();
    await tapKey(tester, key);
  }

  GeoPoint shown(WidgetTester tester) {
    final text = tester.widget<Text>(find.byKey(const Key('map-center'))).data!;
    final [lat, lng] = text.split(', ').map(double.parse).toList();
    return GeoPoint(lat, lng);
  }

  Future<void> pan(WidgetTester tester, Offset by) async {
    await tester.drag(find.byType(FlutterMap), by);
    await settle(tester);
  }

  Future<Map<String, Object?>> save(
    WidgetTester tester,
    FakeBackend backend,
  ) async {
    await tester.enterText(find.byKey(const Key('label')), 'Work');
    for (final field in ['region', 'city', 'district']) {
      await tester.enterText(find.byKey(Key(field)), 'Crater');
    }
    await tester.enterText(
      find.byKey(const Key('details')),
      'Crater, next to the mosque',
    );
    await tester.ensureVisible(find.text(ar.saveAddress));
    await tapText(tester, ar.saveAddress);
    return body(sent(backend, '/api/v1/me/addresses', method: 'POST').single);
  }

  testWidgets(
    'a landmark found by name moves the map; the pin is what counts',
    (tester) async {
      final queries = <Map<String, Object?>>[];
      Map<String, Object?> place(String label) => {
        'lat': 12.8,
        'lng': 45.02,
        'label': label,
        'detail': 'Crater',
        'kind': 'PLACE',
      };
      await open(
        tester,
        search: true,
        before: (backend) {
          backend.overrides['/api/v1/maps/search'] = (r) {
            queries.add(r.queryParameters);
            return reply(
              200,
              ok({
                'available': true,
                'places': r.queryParameters['q'] == 'nowhere'
                    ? <Object?>[]
                    : [place('Aden Mall')],
                'attribution': '© OpenStreetMap contributors',
              }),
            );
          };
          backend.overrides['/api/v1/maps/reverse'] = (_) => reply(
            200,
            ok({
              'available': true,
              'places': [place('Aden Mall')],
              'attribution': '© OpenStreetMap contributors',
            }),
          );
        },
      );
      await tap(tester, 'choose-on-map');
      await tester.enterText(find.byKey(const Key('map-search')), 'nowhere');
      await tester.pump(const Duration(milliseconds: 400));
      await settle(tester);
      expect(find.text(ar.mapSearchNone), findsOneWidget);

      await tester.enterText(find.byKey(const Key('map-search')), 'Aden M');
      await tester.enterText(find.byKey(const Key('map-search')), 'Aden Mall');
      await tester.pump(const Duration(milliseconds: 400));
      await settle(tester);
      expect(queries.map((q) => q['q']), ['nowhere', 'Aden Mall']);
      expect(queries.last['language'], 'ar');
      await tapKey(tester, 'place-0');
      expect(shown(tester), const GeoPoint(12.8, 45.02));
      await tester.pump(const Duration(milliseconds: 400));
      await settle(tester);
      expect(find.text(ar.mapNear('Aden Mall')), findsOneWidget);
      await tapKey(tester, 'map-confirm');
      expect(find.text(ar.locationCaptured), findsOneWidget);
    },
  );

  for (final (name, fail) in [('off', false), ('unreachable', true)]) {
    testWidgets('no map button when the tile source is $name', (tester) async {
      await open(tester, tiles: false, tilesFail: fail);
      expect(find.byKey(const Key('locate')), findsOneWidget);
      expect(find.byKey(const Key('choose-on-map')), findsNothing);
      await tap(tester, 'locate');
      expect(find.text(ar.locationCaptured), findsOneWidget);
      expect(find.byType(FlutterMap), findsNothing);
    });
  }

  testWidgets('opens at the delivery address; the chosen point is saved', (
    tester,
  ) async {
    final location = FixedLocation(gps);
    final backend = await open(tester, location: location);
    await tap(tester, 'choose-on-map');
    expect(shown(tester), const GeoPoint(12.7797, 45.0367));
    expect(find.text(attribution), findsOneWidget);
    expect(
      Directionality.of(tester.element(find.byType(FlutterMap))),
      TextDirection.ltr,
    );

    // The map moves under the pin: dragging it left puts the pin further east.
    await pan(tester, const Offset(-150, 0));
    final moved = shown(tester);
    expect(moved.lng, greaterThan(45.0367));
    expect(moved.lat, closeTo(12.7797, 0.00002));

    await tap(tester, 'map-confirm');
    expect(find.byKey(const Key('map-confirm')), findsNothing);
    expect(find.byKey(const Key('preview-pin')), findsOneWidget);
    expect(find.text(ar.adjustOnMap), findsOneWidget);

    final location0 = (await save(tester, backend))['location']! as Map;
    expect(location0['lat'], closeTo(moved.lat, 0.00001));
    expect(location0['lng'], closeTo(moved.lng, 0.00001));
    expect(location.calls, 0, reason: 'the map needs no permission');
  });

  testWidgets('opens at the point already chosen, and back changes nothing', (
    tester,
  ) async {
    await open(tester);
    await tap(tester, 'locate');
    await tap(tester, 'choose-on-map');
    expect(shown(tester), gps);

    await pan(tester, const Offset(-150, 80));
    expect(shown(tester), isNot(gps));
    await tester.tap(find.byType(BackButton));
    await settle(tester);

    expect(find.text('12.81000, 45.01000'), findsOneWidget);
  });

  testWidgets('leaving a first choice sets no point', (tester) async {
    final backend = await open(tester);
    await tap(tester, 'choose-on-map');
    await tester.tap(find.byType(BackButton));
    await settle(tester);
    expect(find.text(ar.locationCaptured), findsNothing);
    expect(find.byKey(const Key('preview-pin')), findsNothing);
    expect(
      sent(backend, '/api/v1/coverage').where((r) => r.method == 'POST'),
      isEmpty,
    );
  });

  bool canConfirm(WidgetTester tester) =>
      tester
          .widget<FilledButton>(find.byKey(const Key('map-confirm')))
          .onPressed !=
      null;

  testWidgets('the middle of the area is not a choice until the map is moved', (
    tester,
  ) async {
    await open(tester, withAddress: false);
    await tap(tester, 'choose-on-map');
    expect(shown(tester), const GeoPoint(12.875, 45));
    expect(canConfirm(tester), isFalse);
    expect(
      tester.getBottomLeft(find.text(ar.mapHint)).dy,
      lessThan(tester.getTopLeft(find.byKey(const Key('map-confirm'))).dy),
    );

    await tap(tester, 'map-confirm');
    expect(find.byKey(const Key('map-confirm')), findsOneWidget);

    await pan(tester, const Offset(-150, 0));
    expect(canConfirm(tester), isTrue);
    await tap(tester, 'map-confirm');
    expect(find.text(ar.locationCaptured), findsOneWidget);
  });

  testWidgets('using my location is a choice', (tester) async {
    await open(tester, withAddress: false);
    await tap(tester, 'choose-on-map');
    await tap(tester, 'map-my-location');
    expect(canConfirm(tester), isTrue);
  });

  testWidgets('a location outside the area is not a choice', (tester) async {
    await open(
      tester,
      withAddress: false,
      location: FixedLocation(const GeoPoint(15.35, 44.2)),
    );
    await tap(tester, 'choose-on-map');
    await tap(tester, 'map-my-location');
    expect(find.text(ar.mapLocationOutside), findsOneWidget);
    expect(canConfirm(tester), isFalse);
  });

  testWidgets('with the vector map a location anywhere can be chosen', (
    tester,
  ) async {
    const sanaa = GeoPoint(15.35, 44.2);
    // Tests have no network, so the style does not load: the picker still takes the place, and
    // says that the pictures it falls back to do not show it.
    await open(
      tester,
      withAddress: false,
      vectorStyle: 'https://tiles.test/wide/streets-{style}.json',
      location: FixedLocation(sanaa),
    );
    await tap(tester, 'choose-on-map');
    await tap(tester, 'map-my-location');
    expect(find.text(ar.mapLocationOutside), findsNothing);
    expect(shown(tester), sanaa);
    expect(find.text(ar.mapLoadFailed), findsOneWidget);
    expect(canConfirm(tester), isTrue);
  });

  testWidgets('my location in another city opens the map of that city', (
    tester,
  ) async {
    const mukalla = GeoPoint(14.54213, 49.12487);
    final asked = <Map<String, Object?>>[];
    final backend = await open(
      tester,
      withAddress: false,
      location: FixedLocation(mukalla),
      before: (backend) {
        final aden = backend.overrides['/api/v1/maps/tiles']!;
        backend.overrides['/api/v1/maps/tiles'] = (r) {
          asked.add(r.queryParameters);
          if (r.queryParameters['lat'] == null) return aden(r);
          return reply(
            200,
            ok({
              'enabled': true,
              'urlTemplate': 'https://tiles.test/mukalla/{z}/{x}/{y}.png',
              'attribution': attribution,
              'styledUrlTemplate': null,
              'vectorStyleUrl': null,
              'searchEnabled': false,
              'cacheTtlSeconds': null,
              'minZoom': 8,
              'maxZoom': 16,
              'bounds': {
                'west': 48.9,
                'south': 14.4,
                'east': 49.3,
                'north': 14.7,
              },
            }),
          );
        };
      },
    );
    // Opening the form does not tell the server where the phone is.
    expect(asked.single.values.nonNulls, isEmpty);
    await tap(tester, 'choose-on-map');
    await tap(tester, 'map-my-location');
    expect(find.text(ar.mapLocationOutside), findsNothing);
    expect(shown(tester), mukalla);
    expect(asked.last, containsPair('lat', 14.54), reason: 'about 1 km');
    expect(asked.last, containsPair('lng', 49.12));
    expect(
      tester.widget<TileLayer>(find.byType(TileLayer)).urlTemplate,
      contains('/mukalla/'),
    );
    await tap(tester, 'map-confirm');
    expect(find.byKey(const Key('preview-pin')), findsOneWidget);
    final saved = (await save(tester, backend))['location']! as Map;
    expect(saved['lat'], closeTo(mukalla.lat, 0.00001));
  });

  testWidgets('layout and rotation alone choose nothing', (tester) async {
    addTearDown(tester.view.reset);
    await open(tester, withAddress: false);
    await tap(tester, 'choose-on-map');
    tester.view.devicePixelRatio = 1;
    for (final size in const [Size(800, 400), Size(400, 800)]) {
      tester.view.physicalSize = size;
      await settle(tester);
      expect(canConfirm(tester), isFalse);
    }
  });

  testWidgets('a real starting point can be confirmed at once', (tester) async {
    await open(tester);
    await tap(tester, 'choose-on-map');
    expect(canConfirm(tester), isTrue);
  });

  testWidgets('an address outside the tile area is passed over', (
    tester,
  ) async {
    await open(tester, addressAt: {'lat': 15.35, 'lng': 44.2});
    await tap(tester, 'choose-on-map');
    expect(shown(tester), const GeoPoint(12.875, 45));
  });

  testWidgets('with nothing to start from, the device location is asked', (
    tester,
  ) async {
    final location = FixedLocation(gps);
    await open(tester, withAddress: false, area: null, location: location);
    await tap(tester, 'choose-on-map');
    expect(location.calls, 1);
    expect(shown(tester), gps);
    expect(canConfirm(tester), isTrue);
  });

  testWidgets('with nothing to start from and no permission: the reason', (
    tester,
  ) async {
    await open(
      tester,
      withAddress: false,
      area: null,
      location: FixedLocation(gps, problem: LocationProblem.denied),
    );
    await tap(tester, 'choose-on-map');
    expect(find.text(ar.locDenied), findsOneWidget);
    expect(find.byKey(const Key('map-confirm')), findsNothing);
  });

  testWidgets('a denied permission still leaves the map usable', (
    tester,
  ) async {
    await open(
      tester,
      location: FixedLocation(gps, problem: LocationProblem.deniedForever),
    );
    await tap(tester, 'choose-on-map');
    await tap(tester, 'map-my-location');
    expect(find.text(ar.locDeniedForever), findsOneWidget);
    await pan(tester, const Offset(0, 100));
    await tap(tester, 'map-confirm');
    expect(find.text(ar.locationCaptured), findsOneWidget);
  });

  testWidgets('my location moves the pin, but never to the edge of the map', (
    tester,
  ) async {
    await open(tester);
    await tap(tester, 'choose-on-map');
    await tap(tester, 'map-my-location');
    expect(shown(tester).lat, closeTo(gps.lat, 0.00002));
    expect(shown(tester).lng, closeTo(gps.lng, 0.00002));
  });

  testWidgets('a device outside the tile area does not move the pin', (
    tester,
  ) async {
    await open(tester, location: FixedLocation(const GeoPoint(15.35, 44.2)));
    await tap(tester, 'choose-on-map');
    await tap(tester, 'map-my-location');
    expect(find.text(ar.mapLocationOutside), findsOneWidget);
    expect(shown(tester), const GeoPoint(12.7797, 45.0367));

    await tester.tap(find.byType(BackButton));
    await settle(tester);
    await tap(tester, 'locate');
    // The device's own point is kept, said to be off the map rather than drawn at its edge.
    expect(find.byKey(const Key('preview-outside')), findsOneWidget);
    expect(find.text('15.35000, 44.20000'), findsOneWidget);
  });

  testWidgets('the camera stays inside the area and scales the last zoom', (
    tester,
  ) async {
    await open(tester);
    await tap(tester, 'choose-on-map');
    final layer = tester.widget<TileLayer>(find.byType(TileLayer));
    expect((layer.minNativeZoom, layer.maxNativeZoom), (8, 16));
    expect(layer.tileDimension, 256);
    expect(layer.tileBounds, isNotNull);
    final options = tester.widget<FlutterMap>(find.byType(FlutterMap)).options;
    expect((options.minZoom, options.maxZoom), (8, 19));

    for (var i = 0; i < 8; i++) {
      await tester.fling(find.byType(FlutterMap), const Offset(-600, 0), 3000);
      await settle(tester);
    }
    final controller = tester
        .widget<FlutterMap>(find.byType(FlutterMap))
        .mapController!;
    controller.move(controller.camera.center, 8);
    for (var i = 0; i < 4; i++) {
      await pan(tester, const Offset(-600, 0));
    }
    expect(shown(tester).lng, closeTo(45.25, 0.00001));
  });

  testWidgets('the address form of the country is checked on confirm', (
    tester,
  ) async {
    final backend = await open(tester);
    final coverage = backend.overrides['/api/v1/coverage']!;
    backend.overrides['/api/v1/coverage'] = (_) =>
        reply(500, failure('INTERNAL_ERROR'));
    await tap(tester, 'choose-on-map');
    await tap(tester, 'map-confirm');
    expect(
      find.text(ar.errGeneric('6f1d2c3b-0000-4000-8000-000000000002')),
      findsOneWidget,
    );
    expect(find.text(ar.locationCaptured), findsNothing);

    backend.overrides['/api/v1/coverage'] = coverage;
    await tap(tester, 'choose-on-map');
    await tap(tester, 'map-confirm');
    expect(find.byKey(const Key('region')), findsOneWidget);
    expect(find.text(ar.locationCaptured), findsOneWidget);
  });

  testWidgets('a picked point where markets overlap still asks which one', (
    tester,
  ) async {
    final backend = await open(tester);
    final addresses = backend.overrides['/api/v1/me/addresses']!;
    backend.overrides['/api/v1/me/addresses'] = (r) =>
        r.method == 'POST' && !(r.data as String).contains('m-east')
        ? reply(409, {
            'success': false,
            'error': {
              'code': 'MARKET_AMBIGUOUS',
              'message': 'Choose one.',
              'details': [
                {'field': 'marketId', 'issue': 'm-west Aden West'},
                {'field': 'marketId', 'issue': 'm-east Aden East'},
              ],
            },
            'meta': {'requestId': 'req-1'},
          })
        : addresses(r);
    await tap(tester, 'choose-on-map');
    await tap(tester, 'map-confirm');
    await tester.enterText(find.byKey(const Key('label')), 'Work');
    for (final field in ['region', 'city', 'district']) {
      await tester.enterText(find.byKey(Key(field)), 'Crater');
    }
    await tester.enterText(
      find.byKey(const Key('details')),
      'Crater, next to the mosque',
    );
    await tester.ensureVisible(find.text(ar.saveAddress));
    await tapText(tester, ar.saveAddress);
    await tapText(tester, 'Aden East');
    final last = sent(backend, '/api/v1/me/addresses', method: 'POST').last;
    expect(body(last)['marketId'], 'm-east');
  });

  testWidgets('tiles that fail are said, and nothing is blocked', (
    tester,
  ) async {
    // The real tile client: in a widget test every HTTP request it makes is refused.
    final backend = await open(tester, realTileClient: true);
    await tap(tester, 'choose-on-map');
    expect(find.text(ar.mapLoadFailed), findsOneWidget);
    expect(tester.takeException(), isNull);
    await tap(tester, 'map-confirm');
    expect((await save(tester, backend))['location'], addressPoint);
  });

  testWidgets('tiles that load say nothing', (tester) async {
    await open(tester);
    await tap(tester, 'choose-on-map');
    expect(find.text(ar.mapLoadFailed), findsNothing);
  });

  testWidgets('a screen reader reaches the pin position and the buttons', (
    tester,
  ) async {
    final semantics = tester.ensureSemantics();
    await open(tester);
    await tap(tester, 'choose-on-map');
    for (final label in [
      ar.mapConfirm,
      ar.useMyLocation,
      '12.77970, 45.03670',
    ]) {
      expect(
        find.bySemanticsLabel(RegExp(RegExp.escape(label))),
        findsOneWidget,
      );
    }
    expect(
      find.bySemanticsLabel(RegExp(RegExp.escape(ar.mapPickerLabel))),
      findsOneWidget,
    );
    for (final key in ['map-confirm', 'map-my-location']) {
      expect(
        tester.getSize(find.byKey(Key(key))).height,
        greaterThanOrEqualTo(48),
      );
    }
    semantics.dispose();
  });

  for (final language in ['ar', 'en']) {
    testWidgets('small screen and large text without overflow ($language)', (
      tester,
    ) async {
      final s = language == 'ar' ? ar : en;
      await open(tester, locale: Locale(language));
      // Shrunk only now: the screens before this one are not what is tested.
      tester.view.physicalSize = const Size(320, 568);
      tester.view.devicePixelRatio = 1;
      tester.platformDispatcher.textScaleFactorTestValue = 2;
      addTearDown(tester.view.reset);
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
      await settle(tester);
      await tap(tester, 'choose-on-map');
      // The confirm button and the credit are on screen without scrolling.
      final screen = Offset.zero & const Size(320, 568);
      for (final finder in [
        find.byKey(const Key('map-confirm')),
        find.text(attribution),
      ]) {
        final rect = tester.getRect(finder);
        expect(screen.contains(rect.topLeft), isTrue);
        expect(screen.contains(rect.bottomRight - const Offset(1, 1)), isTrue);
      }
      expect(
        tester
            .getRect(find.byType(FlutterMap))
            .contains(tester.getRect(find.text(attribution)).center),
        isTrue,
      );
      expect(find.text(s.mapConfirm), findsOneWidget);
      expect(tester.takeException(), isNull);
      await tap(tester, 'map-confirm');
      expect(tester.takeException(), isNull);
    });
  }

  /// Aden is served, everything south of 12.75 is not.
  void southIsOutside(FakeBackend backend) {
    final served = backend.overrides['/api/v1/coverage']!;
    backend.overrides['/api/v1/coverage'] = (r) =>
        double.parse('${r.queryParameters['lat']}') < 12.75
        ? reply(200, ok({'covered': false, 'ambiguous': false, 'markets': []}))
        : served(r);
  }

  Future<void> rest(WidgetTester tester) async {
    await tester.pump(const Duration(milliseconds: 500));
    await settle(tester);
  }

  FilledButton confirm(WidgetTester tester) =>
      tester.widget(find.byKey(const Key('map-confirm')));

  testWidgets('a pin outside the delivery area is said and not taken', (
    tester,
  ) async {
    final backend = await open(
      tester,
      addressAt: {'lat': 12.74, 'lng': 45.0},
      before: southIsOutside,
    );
    await tap(tester, 'choose-on-map');
    await rest(tester);
    expect(find.text(ar.outsideMovePin), findsOneWidget);
    expect(confirm(tester).onPressed, isNull);
    // Moved back inside: the warning goes and the point can be taken.
    for (var i = 0; i < 12; i++) {
      await pan(tester, const Offset(0, 200));
    }
    expect(shown(tester).lat, greaterThan(12.75));
    await rest(tester);
    expect(find.text(ar.outsideMovePin), findsNothing);
    expect(confirm(tester).onPressed, isNotNull);
    await tap(tester, 'map-confirm');
    expect(find.byKey(const Key('preview-pin')), findsOneWidget);
    expect(find.byKey(const Key('outside-delivery')), findsNothing);
    expect(sent(backend, '/api/v1/me/addresses', method: 'POST'), isEmpty);
  });

  testWidgets('the server is asked once the pin rests, not on every move', (
    tester,
  ) async {
    final backend = await open(tester);
    await tap(tester, 'choose-on-map');
    await rest(tester);
    int asked() => sent(backend, '/api/v1/coverage').length;
    final before = asked();
    final gesture = await tester.startGesture(
      tester.getCenter(find.byType(FlutterMap)),
    );
    for (var i = 0; i < 10; i++) {
      await gesture.moveBy(const Offset(0, 10));
      await tester.pump(const Duration(milliseconds: 20));
    }
    await gesture.up();
    await rest(tester);
    expect(asked(), before + 1);
  });

  testWidgets('an unanswered coverage question stops nothing', (tester) async {
    await open(
      tester,
      before: (backend) =>
          backend.overrides['/api/v1/coverage'] = (_) =>
              reply(500, failure('INTERNAL_ERROR')),
    );
    await tap(tester, 'choose-on-map');
    await rest(tester);
    expect(find.byKey(const Key('map-outside')), findsNothing);
    expect(confirm(tester).onPressed, isNotNull);
  });

  testWidgets('without a map, a location outside is said and not saved', (
    tester,
  ) async {
    final backend = await open(
      tester,
      tiles: false,
      location: FixedLocation(const GeoPoint(12.5, 45)),
      before: southIsOutside,
    );
    await tap(tester, 'locate');
    expect(find.byKey(const Key('outside-delivery')), findsOneWidget);
    await tester.enterText(find.byKey(const Key('label')), 'Work');
    await tester.enterText(find.byKey(const Key('details')), 'By the mosque');
    await tester.ensureVisible(find.text(ar.saveAddress));
    await tapText(tester, ar.saveAddress);
    expect(sent(backend, '/api/v1/me/addresses', method: 'POST'), isEmpty);
  });

  testWidgets('a pin far from the customer is hinted, and still taken', (
    tester,
  ) async {
    final location = FixedLocation(gps)..allowed = const GeoPoint(12.95, 45.1);
    await open(tester, location: location);
    await tap(tester, 'choose-on-map');
    await rest(tester);
    expect(find.text(ar.farAway), findsOneWidget);
    expect(confirm(tester).onPressed, isNotNull);
    expect(location.calls, 0, reason: 'nobody was asked for permission');
  });

  for (final (name, allowed) in [
    ('near', const GeoPoint(12.78, 45.037)),
    ('unknown', null),
  ]) {
    testWidgets('no hint when the customer is $name', (tester) async {
      await open(tester, location: FixedLocation(gps)..allowed = allowed);
      await tap(tester, 'choose-on-map');
      await rest(tester);
      expect(find.text(ar.farAway), findsNothing);
    });
  }

  for (final (language, outside) in [
    ('ar', true),
    ('en', true),
    ('ar', false),
    ('en', false),
  ]) {
    testWidgets(
      'warnings fit a small screen with large text ($language, outside $outside)',
      (tester) async {
        final s = language == 'ar' ? ar : en;
        await open(
          tester,
          locale: Locale(language),
          addressAt: outside ? {'lat': 12.74, 'lng': 45.0} : addressPoint,
          location: FixedLocation(gps)..allowed = const GeoPoint(12.95, 45.1),
          before: southIsOutside,
        );
        tester.view.physicalSize = const Size(320, 568);
        tester.view.devicePixelRatio = 1;
        tester.platformDispatcher.textScaleFactorTestValue = 2;
        addTearDown(tester.view.reset);
        addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
        await settle(tester);
        await tap(tester, 'choose-on-map');
        await rest(tester);
        expect(
          find.text(outside ? s.outsideMovePin : s.farAway),
          findsOneWidget,
        );
        expect(tester.takeException(), isNull);
        await tester.ensureVisible(find.byKey(const Key('map-confirm')));
        expect(tester.takeException(), isNull);
      },
    );
  }

  test('the tile client carries no session', () {
    final container = ProviderContainer();
    addTearDown(container.dispose);
    final tiles = container.read(mapTileProvider)(null) as NetworkTileProvider;
    expect(tiles.headers.keys.map((k) => k.toLowerCase()), isEmpty);
    expect(tiles.cachingProvider, isA<DisabledMapCachingProvider>());
    tiles.dispose();
  });

  testWidgets('tiles are stored only when the policy gives a time', (
    tester,
  ) async {
    final directory = Directory.systemTemp.createTempSync('tiles');
    addTearDown(() => directory.deleteSync(recursive: true));
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      const MethodChannel('plugins.flutter.io/path_provider'),
      (_) async => directory.path,
    );
    expect(tileCache(null), isA<DisabledMapCachingProvider>());
    // ignore: invalid_use_of_internal_member
    final cache = tileCache(3600) as BuiltInMapCachingProviderImpl;
    expect(cache.maxCacheSize, 100000000);
  });
}

class _Tiles extends TileProvider {
  _Tiles(this.bytes);

  final Uint8List bytes;

  @override
  ImageProvider getImage(TileCoordinates coordinates, TileLayer options) =>
      MemoryImage(bytes);
}
