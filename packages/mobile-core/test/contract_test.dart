// Contract check for the generated Dart client (the Dart counterpart of
// packages/api-client-ts/src/contract.typecheck.ts). The client is regenerated from openapi.json
// before analysis in CI, so a renamed or retyped field the apps rely on fails here.
import 'package:dio/dio.dart';
import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:dp_mobile_core/testing.dart';

void main() {
  final now = DateTime.utc(2026, 11, 26, 12);

  Future<MobileApi> api(FakeBackend backend, ClientApp app) async {
    final api = MobileApi.create(
      ApiConfig(baseUrl: Uri.parse('http://api.test'), app: app),
      store: MemoryTokenStore(
        heldSession(1, expiresAt: now.add(const Duration(minutes: 8))),
      ),
      adapter: backend,
      now: () => now,
    );
    await api.session.restore();
    return api;
  }

  test('session operations keep their shape', () {
    const login = LoginDto(
      identifier: '+967771234567',
      password: 'secret-pass',
      clientType: LoginDtoClientType.customerApp,
    );
    expect(login.toJson(), {
      'identifier': '+967771234567',
      'password': 'secret-pass',
      'clientType': 'CUSTOMER_APP',
    });
    final tokens = AuthRefreshResponse200.fromJson(ok(tokens1)).data;
    final String refresh = tokens.refreshToken;
    final num ttl = tokens.accessTokenExpiresIn;
    expect(
      [refresh, ttl, tokens.mfa],
      ['refresh-1', 600, TokensResponseDtoMfa.satisfied],
    );
  });

  test('an enum value added by a newer server decodes as Unknown', () {
    final tokens = AuthLoginResponse200.fromJson(
      ok({...tokens1, 'mfa': 'PASSKEY_REQUIRED'}),
    ).data;
    expect(tokens.mfa, isA<TokensResponseDtoMfaUnknown>());
  });

  test('the profile keeps its session permissions', () async {
    final profile = (await callApi(
      () => api(
        FakeBackend(),
        ClientApp.customer,
      ).then((a) => a.api.me.meProfile()),
    )).data;
    final List<String> permissions = profile.permissions;
    final String? phone = profile.phone;
    expect([permissions, phone], [contains('orders.own'), '+967771234567']);
  });

  test('a courier without work gets null offer and delivery', () async {
    final backend = FakeBackend()
      ..overrides['/api/v1/courier/offers/current'] = ((_) =>
          reply(200, ok(null)))
      ..overrides['/api/v1/courier/deliveries/current'] = ((_) =>
          reply(200, ok(null)));
    final courier = await api(backend, ClientApp.courier);

    final offer = await callApi(
      () => courier.api.couriers.courierOffersCurrent(),
    );
    final delivery = await callApi(
      () => courier.api.couriers.courierDeliveriesCurrent(),
    );

    expect(offer.data, isNull);
    expect(delivery.data, isNull);
  });

  test('placing an order sends the Idempotency-Key the caller chose', () async {
    final backend = FakeBackend()
      ..overrides['/api/v1/orders'] = ((_) =>
          reply(409, failure('QUOTE_EXPIRED')));
    final customer = await api(backend, ClientApp.customer);

    await expectLater(
      callApi(
        () => customer.api.orders.ordersPlace(
          idempotencyKey: 'order-attempt-0001',
          body: const PlaceOrderDto(
            quoteId: '0b7c8a52-4d5e-4f60-8a71-000000000009',
            addressId: '0b7c8a52-4d5e-4f60-8a71-00000000000a',
            paymentMethod: PlaceOrderDtoPaymentMethod.cash,
          ),
        ),
      ),
      throwsA(
        isA<ServerRejection>().having((f) => f.code, 'code', 'QUOTE_EXPIRED'),
      ),
    );
    final RequestOptions sent = backend.requests.single;
    expect(sent.headers['Idempotency-Key'], 'order-attempt-0001');
    expect(sent.headers['Authorization'], 'Bearer access-1');
  });
}

final tokens1 = tokens(1);
