import 'dart:convert';

import 'package:dp_customer/app.dart';
import 'package:dp_customer/core/location/location_source.dart';
import 'package:dp_customer/core/routing/gate.dart';
import 'package:dp_customer/core/routing/router.dart';
import 'package:dp_customer/features/shop_providers.dart';
import 'package:dp_customer/shared/map/base_map.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter/services.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/harness.dart';
import 'support/shop_api.dart';

/// T-MOBILE-012: the delivery address on a map at checkout, and the hint that it is far away.
void main() {
  final grey = base64Decode(
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4nGNoaGj4D8IMMAYAVvQJ/UtL6SwAAAAASUVORK5CYII=',
  );

  Future<(FakeBackend, ShopApi)> checkout(
    WidgetTester tester, {
    bool tiles = true,
    double south = 12.7,
    GeoPoint? here,
    Locale locale = const Locale('ar'),
  }) async {
    final backend = FakeBackend(refreshDelay: Duration.zero);
    final api = ShopApi(backend);
    api.addresses.add(
      ShopApi.address('addr-2', 'Work', location: {'lat': 12.81, 'lng': 45.01}),
    );
    api.cartStoreId = ShopApi.storeId;
    api.cartItems.add({
      'id': 'item-1',
      'productId': ShopApi.productId,
      'variantId': null,
      'optionIds': [ShopApi.optionSpicy],
      'quantity': 1,
    });
    backend.overrides['/api/v1/maps/tiles'] = (_) => reply(
      200,
      ok({
        'enabled': tiles,
        'urlTemplate': tiles ? 'https://tiles.test/{z}/{x}/{y}.png' : null,
        'attribution': tiles ? '© OpenStreetMap contributors' : null,
        'styledUrlTemplate': null,
        'vectorStyleUrl': null,
        'searchEnabled': false,
        'cacheTtlSeconds': null,
        'minZoom': tiles ? 8 : null,
        'maxZoom': tiles ? 16 : null,
        'bounds': tiles
            ? {'west': 44.75, 'south': south, 'east': 45.25, 'north': 13.05}
            : null,
      }),
    );
    await launch(
      tester,
      backend: backend,
      store: signedInStore(),
      locale: locale,
      location: FixedLocation(const GeoPoint(12.7797, 45.0367))..allowed = here,
      overrides: [mapTileProvider.overrideWithValue((_) => _Tiles(grey))],
    );
    ProviderScope.containerOf(tester.element(find.byType(CustomerApp)))
        .read(routerProvider)
        .go(Routes.checkout);
    await settle(tester);
    return (backend, api);
  }

  testWidgets('the address is on the map, with its credit', (tester) async {
    await checkout(tester);
    expect(find.byKey(const Key('preview-pin')), findsOneWidget);
    expect(find.text('© OpenStreetMap contributors'), findsOneWidget);
    expect(find.byKey(const Key('checkout-far')), findsNothing);
  });

  for (final (name, tiles, south) in [
    ('without a tile source', false, 12.7),
    ('where the tiles do not reach', true, 12.95),
  ]) {
    testWidgets('$name the address is words only', (tester) async {
      await checkout(tester, tiles: tiles, south: south);
      expect(find.byType(FlutterMap), findsNothing);
      expect(find.byKey(const Key('checkout-change-address')), findsOneWidget);
      expect(find.text(ar.placeOrder), findsOneWidget);
    });
  }

  testWidgets('an address far from the customer is hinted, not refused', (
    tester,
  ) async {
    await checkout(tester, here: const GeoPoint(12.95, 45.1));
    expect(find.text(ar.farAway), findsOneWidget);
    expect(find.text(ar.placeOrder), findsOneWidget);
  });

  testWidgets('changing the address asks for a new quote for it', (
    tester,
  ) async {
    final (backend, api) = await checkout(tester);
    List<Object?> quoted() => [
      for (final r in sent(backend, '/api/v1/checkout/quote'))
        api.body(r)['addressId'],
    ];
    expect(quoted(), hasLength(1));
    final first = quoted().single;
    await tester.ensureVisible(
      find.byKey(const Key('checkout-change-address')),
    );
    await tester.pump();
    await tapKey(tester, 'checkout-change-address');
    await tapText(tester, 'Work');
    expect(find.text(ar.checkoutTitle), findsOneWidget);
    expect(find.textContaining('Work'), findsOneWidget);
    expect(first, isNot('addr-2'));
    expect(quoted().last, 'addr-2');
    final container = ProviderScope.containerOf(
      tester.element(find.byType(CustomerApp)),
    );
    expect(container.read(deliveryAddressProvider).value?.id, 'addr-2');
  });

  testWidgets('coming back without a change keeps the quote', (tester) async {
    final (backend, _) = await checkout(tester);
    await tapKey(tester, 'checkout-change-address');
    await tester.tap(find.byType(BackButton));
    await settle(tester);
    expect(sent(backend, '/api/v1/checkout/quote'), hasLength(1));
    expect(find.text(ar.placeOrder), findsOneWidget);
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
      await checkout(
        tester,
        locale: Locale(language),
        here: const GeoPoint(12.95, 45.1),
      );
      expect(find.byKey(const Key('preview-pin')), findsOneWidget);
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
