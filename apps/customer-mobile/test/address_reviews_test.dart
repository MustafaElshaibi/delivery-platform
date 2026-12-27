import 'dart:convert';

import 'package:dp_customer/core/routing/gate.dart';
import 'package:dp_customer/core/routing/router.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/harness.dart';
import 'support/shop_api.dart';

/// T-MOBILE-014: saved addresses can be corrected, made the default and deleted; the reviews of
/// a store can be read.
void main() {
  late FakeBackend backend;
  late List<Map<String, Object?>> addresses;

  Map<String, Object?> address(String id, String label, {bool first = false}) =>
      {
        'id': id,
        'label': label,
        'details': 'Crater, near the old market',
        'courierNotes': 'Blue door',
        'contactName': null,
        'contactPhone': null,
        'location': {'lat': 12.78, 'lng': 45.03},
        'marketId': null,
        'countryCode': 'YE',
        for (final f in [
          'region',
          'city',
          'district',
          'street',
          'building',
          'floor',
          'unit',
          'postalCode',
          'landmark',
        ])
          f: null,
        'isDefault': first,
        'createdAt': '2026-11-27T10:00:00.000Z',
        'updatedAt': '2026-11-27T10:00:00.000Z',
      };

  Future<void> start(WidgetTester tester, String route) async {
    tester.view.physicalSize = const Size(1200, 2700);
    addTearDown(tester.view.reset);
    backend = FakeBackend(refreshDelay: Duration.zero);
    ShopApi(backend);
    addresses = [address('a', 'Home', first: true), address('b', 'Work')];
    backend.overrides['/api/v1/me/addresses'] = (_) =>
        reply(200, ok([...addresses]));
    for (final id in ['a', 'b']) {
      backend.overrides['/api/v1/me/addresses/$id'] = (r) {
        final i = addresses.indexWhere((a) => a['id'] == id);
        if (r.method == 'DELETE') {
          addresses.removeAt(i);
          return reply(200, ok({'status': 'deleted'}));
        }
        addresses[i] = {
          ...addresses[i],
          ...(jsonDecode(r.data as String) as Map).cast<String, Object?>(),
        };
        return reply(200, ok(addresses[i]));
      };
      backend.overrides['/api/v1/me/addresses/$id/default'] = (_) {
        for (final a in addresses) {
          a['isDefault'] = a['id'] == id;
        }
        return reply(200, ok(addresses.firstWhere((a) => a['id'] == id)));
      };
    }
    await launch(
      tester,
      backend: backend,
      store: signedInStore(),
      locale: const Locale('en'),
    );
    final app = tester.element(find.byType(Scaffold).first);
    ProviderScope.containerOf(app).read(routerProvider).go(route);
    await settle(tester);
  }

  testWidgets('another address becomes the default', (tester) async {
    await start(tester, Routes.addresses);
    expect(find.text('Home · ${en.defaultAddress}'), findsOneWidget);
    await tapKey(tester, 'address-menu-a');
    expect(find.text('Make it the default'), findsNothing);
    await tapText(tester, 'Edit');
    await tester.tapAt(const Offset(20, 20));
    await settle(tester);

    await tapKey(tester, 'address-menu-b');
    await tapText(tester, 'Make it the default');
    expect(find.text('Work · ${en.defaultAddress}'), findsOneWidget);
  });

  testWidgets('deleting asks first', (tester) async {
    await start(tester, Routes.addresses);
    await tapKey(tester, 'address-menu-b');
    await tapText(tester, 'Delete');
    await tapText(tester, en.cancel);
    expect(find.text('Work'), findsOneWidget);
    await tapKey(tester, 'address-menu-b');
    await tapText(tester, 'Delete');
    await tapKey(tester, 'address-remove-confirm');
    expect(find.text('Work'), findsNothing);
    expect(addresses.single['id'], 'a');
  });

  testWidgets('an edit sends only what differs, and can clear the notes', (
    tester,
  ) async {
    await start(tester, Routes.addresses);
    await tapKey(tester, 'address-menu-b');
    await tapText(tester, 'Edit');
    await tester.enterText(find.byKey(const Key('edit-details')), 'x');
    await tapText(tester, en.saveAddress);
    expect(find.text(en.detailsRule), findsOneWidget);
    await tester.enterText(
      find.byKey(const Key('edit-details')),
      'Crater, near the old market',
    );
    await tester.enterText(find.byKey(const Key('edit-label')), 'Office');
    await tester.enterText(find.byKey(const Key('edit-notes')), '');
    await tapText(tester, en.saveAddress);
    expect(find.text('Office'), findsOneWidget);
    expect(
      jsonDecode(
        backend.requests
                .lastWhere((r) => r.path == '/api/v1/me/addresses/b')
                .data
            as String,
      ),
      {'label': 'Office', 'courierNotes': ''},
    );
  });

  group('reviews', () {
    Future<void> open(WidgetTester tester, {bool rated = true}) async {
      await start(tester, Routes.home);
      backend.overrides['/api/v1/stores/${ShopApi.storeId}'] = (_) => reply(
        200,
        ok({
          ...ShopApi.store(ShopApi.storeId),
          if (rated) 'rating': {'average': '4.3', 'count': 12},
        }),
      );
      final app = tester.element(find.byType(Scaffold).first);
      ProviderScope.containerOf(app)
          .read(routerProvider)
          .go(Routes.store(ShopApi.storeId));
      await settle(tester);
    }

    testWidgets('the comments with their dates, nobody named', (tester) async {
      await open(tester);
      backend.overrides['/api/v1/stores/${ShopApi.storeId}/reviews'] = (_) =>
          reply(
            200,
            ok({
              'rating': {'average': '4.3', 'count': 12},
              'comments': [
                {'comment': 'Hot and on time', 'date': '2026-12-01'},
              ],
            }),
          );
      await tapKey(tester, 'store-reviews');
      expect(find.text('Hot and on time'), findsOneWidget);
      expect(find.text('4.3'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });

    testWidgets('no comments, or none that can be read', (tester) async {
      await open(tester);
      var fails = true;
      backend.overrides['/api/v1/stores/${ShopApi.storeId}/reviews'] = (_) =>
          fails
          ? reply(500, failure('INTERNAL_ERROR'))
          : reply(
              200,
              ok({
                'rating': {'average': '4.3', 'count': 12},
                'comments': <Object?>[],
              }),
            );
      await tapKey(tester, 'store-reviews');
      expect(find.text('The reviews could not be loaded.'), findsOneWidget);
      fails = false;
      await tapText(tester, en.retry);
      expect(find.textContaining('no written comments'), findsOneWidget);
    });

    testWidgets('a store without a rating has nothing to read', (tester) async {
      await open(tester, rated: false);
      expect(find.byKey(const Key('store-reviews')), findsNothing);
    });
  });
}
