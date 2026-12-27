import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dp_customer/app.dart';
import 'package:dp_customer/core/routing/gate.dart';
import 'package:dp_customer/core/routing/router.dart';
import 'package:dp_customer/features/orders/order_tracking.dart';
import 'package:dp_customer/shared/map/base_map.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'support/harness.dart';
import 'support/shop_api.dart';

/// T-MOBILE-004: the order screen shows where the order is only as the server allows it, ages
/// the position, follows live events and stops asking when nobody is looking.
void main() {
  const orderId = 'order-1';
  const path = '/api/v1/orders/$orderId/tracking';
  final start = DateTime.utc(2026, 1, 1, 12);

  /// A one-pixel tile, so no test touches the network.
  final pixel = base64Decode(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  );

  late DateTime now;
  late Map<String, Object?> tracking;
  late String deliveryStatus;

  Map<String, Object?> view(
    String state, {
    double? lat,
    DateTime? recordedAt,
  }) => {
    'state': state,
    'position': lat == null
        ? null
        : {
            'lat': lat,
            'lng': 45.0367,
            'recordedAt': (recordedAt ?? now).toIso8601String(),
          },
    'destination': {'lat': 12.7797, 'lng': 45.0367},
    'vehicleType': lat == null ? null : 'CAR',
    'route': null,
    'store': null,
    'straightLineMeters': lat == null ? null : 111,
    'staleAfterSeconds': 60,
    'minIntervalSeconds': 10,
    'asOf': now.toIso8601String(),
  };

  setUp(() {
    now = start;
    deliveryStatus = 'EN_ROUTE';
    tracking = view('ON_THE_WAY', lat: 12.7807);
  });

  Future<FakeBackend> open(WidgetTester tester, {bool tiles = true}) async {
    final backend = FakeBackend(refreshDelay: Duration.zero);
    ShopApi(backend);
    backend.overrides['/api/v1/orders/$orderId'] = (_) => reply(
      200,
      ok({
        ...ShopApi.order(orderId),
        'customerStatus': 'ON_THE_WAY',
        'deliveryStatus': deliveryStatus,
      }),
    );
    // The server stamps its time on each answer.
    backend.overrides[path] = (_) =>
        reply(200, ok({...tracking, 'asOf': now.toIso8601String()}));
    backend.overrides['/api/v1/maps/tiles'] = (_) => reply(
      200,
      ok({
        'enabled': tiles,
        'urlTemplate': tiles ? 'https://tiles.test/{z}/{x}/{y}.png' : null,
        'attribution': tiles ? '© Test tiles' : null,
        'styledUrlTemplate': null,
        'vectorStyleUrl': null,
        'searchEnabled': false,
        'cacheTtlSeconds': null,
        'minZoom': null,
        'maxZoom': null,
        'bounds': null,
      }),
    );
    await launch(
      tester,
      backend: backend,
      store: signedInStore(),
      overrides: [
        trackingClockProvider.overrideWithValue(() => now),
        mapTileProvider.overrideWithValue((_) => _OnePixel(pixel)),
      ],
    );
    await tester.runAsync(realtime.connect);
    final container = ProviderScope.containerOf(
      tester.element(find.byType(CustomerApp)),
    );
    container.read(routerProvider).go(Routes.order(orderId));
    await settle(tester);
    return backend;
  }

  int asked(FakeBackend backend) => sent(backend, path).length;

  /// Lets [seconds] pass for the app's timers and its clock.
  Future<void> pass(WidgetTester tester, int seconds) async {
    for (var i = 0; i < seconds; i += 5) {
      now = now.add(const Duration(seconds: 5));
      await tester.pump(const Duration(seconds: 5));
      await settle(tester);
    }
  }

  /// Removes the app: a timer left behind would fail the test.
  Future<void> close(WidgetTester tester) async {
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 1));
  }

  testWidgets('on the way: the map with its attribution and the text', (
    tester,
  ) async {
    final semantics = tester.ensureSemantics();
    await open(tester);

    expect(find.byKey(const Key('map-courier')), findsOneWidget);
    expect(find.byKey(const Key('map-destination')), findsOneWidget);
    expect(find.text('© Test tiles'), findsOneWidget);
    expect(find.text(ar.trackingDistance(111)), findsOneWidget);
    expect(
      Directionality.of(tester.element(find.byType(FlutterMap))),
      TextDirection.ltr,
    );
    expect(find.bySemanticsLabel(ar.trackingMapLabel), findsOneWidget);
    semantics.dispose();
    await close(tester);
  });

  testWidgets(
    'with a road route: the arrival time and what is left of the road',
    (tester) async {
      // 12.7807 to 12.7797 on one meridian: the live event moves the courier half way.
      tracking = {
        ...view('ON_THE_WAY', lat: 12.7807),
        'route': {
          'distanceMeters': 1400,
          'durationSeconds': 240,
          'polyline': 'kf_mAkf{qGfE?',
          'attribution': '© Test roads',
        },
      };
      await open(tester);
      expect(
        find.text(ar.trackingEta(const Duration(minutes: 4))),
        findsOneWidget,
      );
      expect(find.text(ar.trackingRoad(1400)), findsOneWidget);
      expect(find.text('© Test tiles · © Test roads'), findsOneWidget);
      expect(find.byType(PolylineLayer), findsOneWidget);

      realtime.emit('delivery.location_updated', {
        'orderId': orderId,
        'lat': 12.7802,
        'lng': 45.0367,
        'recordedAt': now.add(const Duration(seconds: 1)).toIso8601String(),
      });
      await settle(tester);
      expect(
        find.text(ar.trackingEta(const Duration(minutes: 2))),
        findsOneWidget,
      );

      // An old position promises nothing.
      await pass(tester, 40);
      expect(find.byKey(const Key('tracking-eta')), findsNothing);
      await close(tester);
    },
  );

  testWidgets('a screen reader hears state changes, not the passing time', (
    tester,
  ) async {
    final semantics = tester.ensureSemantics();
    await open(tester);
    String announced() {
      final node = tester.getSemantics(find.byKey(const Key('tracking-state')));
      expect(node.flagsCollection.isLiveRegion, isTrue);
      return node.label;
    }

    expect(announced(), ar.trackingOnTheWay);
    // The same fix keeps coming back: the age on screen grows, the announcement does not.
    tracking = view('ON_THE_WAY', lat: 12.7807, recordedAt: start);
    for (var i = 0; i < 4; i++) {
      await pass(tester, 5);
      expect(announced(), ar.trackingOnTheWay);
    }
    expect(
      find.text(ar.trackingUpdated(const Duration(seconds: 20))),
      findsOneWidget,
    );
    // Still readable, outside the announced line.
    expect(
      find.bySemanticsLabel(RegExp(RegExp.escape(ar.trackingDistance(111)))),
      findsOneWidget,
    );

    await pass(tester, 15);
    expect(announced(), ar.trackingLastKnown);
    await pass(tester, 30);
    expect(announced(), ar.trackingUnavailable);
    semantics.dispose();
    await close(tester);
  });

  testWidgets('without a tile provider: text only', (tester) async {
    await open(tester, tiles: false);

    expect(find.byType(FlutterMap), findsNothing);
    expect(find.text(ar.trackingDistance(111)), findsOneWidget);
    expect(find.text(ar.trackingUpdated(Duration.zero)), findsOneWidget);
    await close(tester);
  });

  testWidgets('an old position is marked, then hidden', (tester) async {
    await open(tester);
    // The courier's reports stop: the same fix keeps coming back.

    await pass(tester, 30);
    expect(find.text(ar.trackingLastKnown), findsOneWidget);
    expect(find.byKey(const Key('map-courier')), findsOneWidget);

    await pass(tester, 30);
    expect(find.text(ar.trackingUnavailable), findsOneWidget);
    expect(find.byType(FlutterMap), findsNothing);
    await close(tester);
  });

  testWidgets('nothing before the order is on the way or after it ends', (
    tester,
  ) async {
    deliveryStatus = 'AT_STORE';
    final backend = await open(tester);
    expect(find.byKey(const Key('tracking')), findsNothing);
    expect(asked(backend), 0);

    deliveryStatus = 'EN_ROUTE';
    realtime.emit('delivery.status_changed', {'orderId': orderId});
    await settle(tester);
    expect(find.byKey(const Key('map-courier')), findsOneWidget);

    deliveryStatus = 'DELIVERED';
    tracking = view('ENDED');
    realtime.emit('delivery.status_changed', {'orderId': orderId});
    await settle(tester);
    expect(find.byKey(const Key('tracking')), findsNothing);
    final after = asked(backend);
    await pass(tester, 90);
    expect(asked(backend), after);
    await close(tester);
  });

  testWidgets('follows live positions of this order only', (tester) async {
    await open(tester);
    Future<void> emit(String order, double lat) async {
      now = now.add(const Duration(seconds: 5));
      realtime.emit('delivery.location_updated', {
        'orderId': order,
        'lat': lat,
        'lng': 45.0367,
        'recordedAt': now.toIso8601String(),
      });
      await settle(tester);
    }

    await emit('another-order', 12.80);
    expect(find.text(ar.trackingDistance(111)), findsOneWidget);

    await emit(orderId, 12.7897);
    expect(find.text(ar.trackingDistance(111)), findsNothing);
    expect(find.text(ar.trackingUpdated(Duration.zero)), findsOneWidget);
    await close(tester);
  });

  testWidgets('a reconnect asks again, and the server saying none wins', (
    tester,
  ) async {
    final backend = await open(tester);
    final before = asked(backend);

    tracking = view('UNAVAILABLE');
    realtime.drop();
    await tester.runAsync(realtime.connect);
    await settle(tester);

    expect(asked(backend), greaterThan(before));
    expect(find.text(ar.trackingUnavailable), findsOneWidget);
    expect(find.byType(FlutterMap), findsNothing);
    await close(tester);
  });

  testWidgets('asks no sooner than the interval, and not while unseen', (
    tester,
  ) async {
    final backend = await open(tester);
    realtime.drop();
    await settle(tester);
    var before = asked(backend);
    await pass(tester, 5);
    expect(asked(backend), before);
    await pass(tester, 30);
    expect(asked(backend) - before, inInclusiveRange(1, 3));

    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    before = asked(backend);
    await pass(tester, 120);
    expect(asked(backend), before);

    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await settle(tester);
    expect(asked(backend), before + 1);
    await close(tester);
  });

  testWidgets('a page on top of the order stops the asking', (tester) async {
    final backend = await open(tester);
    final container = ProviderScope.containerOf(
      tester.element(find.byType(CustomerApp)),
    );
    unawaited(container.read(routerProvider).push(Routes.notifications));
    await settle(tester);
    final before = asked(backend);

    await pass(tester, 120);

    expect(asked(backend), before);
    await close(tester);
  });
}

class _OnePixel extends TileProvider {
  _OnePixel(this.bytes);

  final Uint8List bytes;

  @override
  ImageProvider getImage(TileCoordinates coordinates, TileLayer options) =>
      MemoryImage(bytes);
}
