import 'dart:async';

import 'package:dio/dio.dart';
import 'package:dp_customer/core/providers.dart';
import 'package:dp_customer/features/shop_providers.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'support/shop_api.dart';

/// The cart can be reloaded, signed out or disposed while a change is on its way.
void main() {
  late FakeBackend backend;
  late MobileApi mobile;
  late ProviderContainer container;
  late Completer<void> reached;
  late Completer<void> release;

  Future<Future<Object?>> adding() async {
    backend = FakeBackend(refreshDelay: Duration.zero);
    ShopApi(backend);
    reached = Completer<void>();
    release = Completer<void>();
    final answer = backend.overrides['/api/v1/cart/items']!;
    backend.overrides['/api/v1/cart/items'] = (RequestOptions o) async {
      reached.complete();
      await release.future;
      return answer(o);
    };
    mobile = MobileApi.create(
      ApiConfig(baseUrl: Uri.parse('http://api.test'), app: ClientApp.customer),
      store: MemoryTokenStore(heldSession(1, expiresAt: DateTime.utc(2100))),
      adapter: backend,
    );
    await mobile.session.restore();
    container = ProviderContainer(
      overrides: [mobileApiProvider.overrideWithValue(mobile)],
    );
    addTearDown(container.dispose);
    container.listen(sessionStateProvider, (_, _) {});
    await container.read(sessionStateProvider.future);
    container.listen(cartProvider, (_, _) {});
    await container.read(cartProvider.future);
    final change = container
        .read(cartProvider.notifier)
        .add(
          storeId: ShopApi.storeId,
          productId: ShopApi.productId,
          quantity: 1,
        );
    await reached.future;
    return change;
  }

  test('disposed while adding: the change still answers', () async {
    final change = await adding();

    container.dispose();
    release.complete();

    await expectLater(change, completes);
  });

  test('reloaded while adding: the item shows', () async {
    final change = await adding();

    container.invalidate(cartProvider);
    await container.read(cartProvider.future);
    release.complete();
    await change;
    await Future<void>.delayed(const Duration(milliseconds: 100));

    final cart = await container.read(cartProvider.future);
    expect(cart.items, hasLength(1));
  });

  test('signed out while adding: the old cart does not come back', () async {
    final change = await adding();

    await mobile.session.signOut();
    await Future<void>.delayed(const Duration(milliseconds: 50));
    expect((await container.read(cartProvider.future)).items, isEmpty);
    release.complete();
    await change;
    await Future<void>.delayed(const Duration(milliseconds: 100));

    expect((await container.read(cartProvider.future)).items, isEmpty);
  });
}
