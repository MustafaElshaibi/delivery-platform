import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:dp_mobile_core/testing.dart';

/// A scripted customer API behind [FakeBackend]: addresses, browse, cart, quotes and orders, with
/// the server's rules the app depends on (one-store cart, a quote per cart, idempotent orders).
/// Tests change its fields to script refusals.
class ShopApi {
  ShopApi(this.backend, {this._verified = true, bool withAddress = true}) {
    if (withAddress) addresses.add(address('addr-1', 'Home', isDefault: true));
    _install();
  }

  final FakeBackend backend;
  bool _verified;

  final addresses = <Map<String, Object?>>[];
  final cartItems = <Map<String, Object?>>[];
  String? cartStoreId;

  /// Coverage at the address: null means covered by one market.
  Map<String, Object?>? coverage;

  /// Returned by the next `POST /orders` instead of success, then cleared.
  final placeRefusals = <ResponseBody Function()>[];

  /// Idempotency-Key → the order it created (replayed on a retry with the same key).
  final placedByKey = <String, Map<String, Object?>>{};
  final placeKeys = <String>[];
  int quoteSeq = 0;
  int orderSeq = 0;

  /// What the stores offer for later (T-ORDER-011): nothing until a test says so.
  bool laterOffered = false;
  List<Map<String, Object?>> windows = [];

  set verified(bool v) => _verified = v;

  static const storeId = '11111111-1111-4111-8111-000000000001';
  static const otherStoreId = '11111111-1111-4111-8111-000000000002';
  static const productId = '22222222-2222-4222-8222-000000000001';
  static const groupId = '33333333-3333-4333-8333-000000000001';
  static const optionSpicy = '44444444-4444-4444-8444-000000000001';
  static const optionMild = '44444444-4444-4444-8444-000000000002';

  Map<String, Object?> body(RequestOptions r) => r.data == null
      ? const {}
      : jsonDecode(r.data as String) as Map<String, Object?>;

  void _install() {
    final o = backend.overrides;
    o['/api/v1/me'] = (_) =>
        reply(200, ok({...me, 'phoneVerified': _verified}));
    o['/api/v1/me/addresses'] = (r) {
      if (r.method == 'POST') {
        final b = body(r);
        final created = address(
          'addr-${addresses.length + 1}',
          b['label']! as String,
          isDefault: addresses.isEmpty,
          location: b['location']! as Map<String, Object?>,
          details: b['details']! as String,
        );
        addresses.add(created);
        return reply(201, ok(created));
      }
      return reply(200, ok(addresses));
    };
    o['/api/v1/me/addresses/addr-1'] = (r) {
      addresses[0] = {...addresses[0], 'marketId': body(r)['marketId']};
      return reply(200, ok(addresses[0]));
    };
    o['/api/v1/address-rules/YE'] = (_) => reply(
      200,
      ok([
        for (final name in ['region', 'city', 'district'])
          {'name': name, 'required': true},
        {'name': 'landmark', 'required': false},
      ]),
    );
    o['/api/v1/coverage'] = (_) => reply(200, ok(coverage ?? oneMarket));
    o['/api/v1/store-types'] = (r) {
      final c = coverage ?? oneMarket;
      if (c['covered'] == false) return reply(200, ok(<Object?>[]));
      if (c['ambiguous'] == true && r.queryParameters['marketId'] == null) {
        return reply(409, failure('MARKET_AMBIGUOUS'));
      }
      return reply(200, ok([kind('RESTAURANT', 'Restaurant', 'مطعم')]));
    };
    o['/api/v1/stores'] = (r) {
      final c = coverage ?? oneMarket;
      if (c['covered'] == false) return reply(200, ok(<Object?>[]));
      if (c['ambiguous'] == true && r.queryParameters['marketId'] == null) {
        return reply(409, failure('MARKET_AMBIGUOUS'));
      }
      return reply(200, ok([store(storeId)]));
    };
    for (final id in [storeId, otherStoreId]) {
      o['/api/v1/stores/$id'] = (_) => reply(200, ok(store(id)));
      o['/api/v1/stores/$id/products'] = (_) => reply(200, ok([product()]));
      o['/api/v1/stores/$id/offers'] = (_) => reply(200, ok(<Object?>[]));
    }
    o['/api/v1/categories'] = (_) => reply(
      200,
      ok([
        {'id': 'cat-1', 'name': 'Mains', 'nameAr': 'الأطباق الرئيسية'},
      ]),
    );
    o['/api/v1/cart'] = (r) {
      if (r.method == 'DELETE') {
        cartItems.clear();
        cartStoreId = null;
      }
      return reply(200, ok(cart()));
    };
    o['/api/v1/cart/items'] = (r) {
      final b = body(r);
      if (cartStoreId != null &&
          cartStoreId != b['storeId'] &&
          b['replaceCart'] != true) {
        return reply(409, failure('CART_STORE_MISMATCH'));
      }
      if (cartStoreId != b['storeId']) cartItems.clear();
      cartStoreId = b['storeId']! as String;
      cartItems.add({
        'id': 'item-${cartItems.length + 1}',
        'productId': b['productId'],
        'variantId': b['variantId'],
        'optionIds': b['optionIds'] ?? <Object?>[],
        'quantity': b['quantity'],
      });
      return reply(201, ok(cart()));
    };
    o['/api/v1/checkout/windows'] = (_) =>
        reply(200, ok({'offered': laterOffered, 'windows': windows}));
    o['/api/v1/checkout/quote'] = (r) {
      final asked = body(r)['windowStartsAt'] as String?;
      final window = windows
          .where(
            (w) =>
                asked != null &&
                DateTime.parse(w['startsAt']! as String) ==
                    DateTime.parse(asked),
          )
          .firstOrNull;
      return reply(
        201,
        ok({
          ...quote('q-${++quoteSeq}'),
          'deliveryWindow': window == null ? null : windowOf(window),
          'cancellationDeadline': window?['cancellationDeadline'],
        }),
      );
    };
    o['/api/v1/store-offers'] = (_) => reply(200, ok(<Object?>[]));
    o['/api/v1/orders'] = (r) {
      if (r.method == 'GET') {
        return reply(
          200,
          ok([
            for (final order in placedByKey.values)
              {
                'id': order['id'],
                'orderNumber': '48213907',
                'storeId': storeId,
                'storeName': 'Zurbian House',
                'status': 'PLACED',
                'customerStatus': 'WAITING_FOR_STORE',
                'deliveryWindow': null,
                'currency': 'YER',
                'payableMinor': '260000',
                'confirmedPayableMinor': '260000',
                ...listed,
                'createdAt': '2026-11-27T10:00:00.000Z',
              },
          ]),
        );
      }
      final key = r.headers['Idempotency-Key']! as String;
      placeKeys.add(key);
      final replay = placedByKey[key];
      if (replay != null) return reply(201, ok(replay));
      if (placeRefusals.isNotEmpty) return placeRefusals.removeAt(0)();
      final created = order('order-${++orderSeq}');
      placedByKey[key] = created;
      serveOrder(created['id']! as String);
      return reply(201, ok(created));
    };
  }

  /// Registers a stored quote the server can name in `QUOTE_CHANGED`.
  void storeQuote(String quoteId, {String payableMinor = '275000'}) {
    backend.overrides['/api/v1/checkout/quotes/$quoteId'] = (_) =>
        reply(200, ok(quote(quoteId, payableMinor: payableMinor)));
  }

  void serveOrder(String orderId) {
    backend.overrides['/api/v1/orders/$orderId'] = (_) =>
        reply(200, ok(order(orderId)));
  }

  static Map<String, Object?> address(
    String id,
    String label, {
    bool isDefault = false,
    Map<String, Object?> location = const {'lat': 12.7797, 'lng': 45.0367},
    String details = 'Crater, near the old market',
    String? marketId,
  }) => {
    'id': id,
    'label': label,
    'details': details,
    'courierNotes': null,
    'contactName': null,
    'contactPhone': null,
    'location': location,
    'countryCode': 'YE',
    'region': null,
    'city': null,
    'district': null,
    'street': null,
    'building': null,
    'floor': null,
    'unit': null,
    'postalCode': null,
    'landmark': null,
    'marketId': marketId,
    'isDefault': isDefault,
    'createdAt': '2026-11-27T10:00:00.000Z',
    'updatedAt': '2026-11-27T10:00:00.000Z',
  };

  static const oneMarket = {
    'covered': true,
    'ambiguous': false,
    'markets': [
      {
        'marketId': 'm-aden',
        'marketCode': 'aden-yer',
        'marketName': 'Aden (YER)',
        'currencyCode': 'YER',
        'countryCode': 'YE',
        'languages': ['ar', 'en'],
        'defaultLanguage': 'ar',
      },
    ],
  };

  static Map<String, Object?> kind(
    String code,
    String name,
    String nameAr, {
    String? icon,
    int branches = 1,
  }) => {
    'code': code,
    'name': name,
    'nameAr': nameAr,
    'icon': icon ?? code.toLowerCase(),
    'branchCount': branches,
  };

  static Map<String, Object?> store(
    String id, {
    bool open = true,
    Map<String, Object?>? type,
  }) => {
    'id': id,
    'name': id == storeId ? 'Zurbian House' : 'Other Store',
    'nameAr': id == storeId ? 'بيت الزربيان' : null,
    'kind': type?['code'] ?? 'RESTAURANT',
    'type':
        type ??
        {
          'code': 'RESTAURANT',
          'name': 'Restaurant',
          'nameAr': 'مطعم',
          'icon': 'restaurant',
          'asksMissingItems': false,
        },
    'addressText': 'Crater',
    'location': {'lat': 12.78, 'lng': 45.03},
    'timezone': 'Asia/Aden',
    'currency': {'code': 'YER', 'exponent': 2},
    'prepTimeMinutes': 20,
    'minimumOrderMinor': null,
    'hours': <Object?>[],
    'openNow': {'open': open, 'reason': open ? 'OPEN' : 'OUTSIDE_HOURS'},
    'rating': null,
    'logoUrl': null,
    'coverUrl': null,
  };

  static Map<String, Object?> product() => {
    'id': productId,
    'categoryId': 'cat-1',
    'name': 'Zurbian',
    'nameAr': 'زربيان',
    'description': 'Rice and lamb',
    'priceMinor': '200000',
    'imageUrl': null,
    'requiresPrescription': false,
    'variants': <Object?>[],
    'optionGroups': [
      {
        'id': groupId,
        'name': 'Spice',
        'nameAr': 'الحرارة',
        'minSelect': 1,
        'maxSelect': 1,
        'options': [
          {
            'id': optionSpicy,
            'name': 'Spicy',
            'nameAr': 'حار',
            'priceMinor': '0',
            'isAvailable': true,
          },
          {
            'id': optionMild,
            'name': 'Mild',
            'nameAr': 'خفيف',
            'priceMinor': '0',
            'isAvailable': true,
          },
        ],
      },
    ],
  };

  Map<String, Object?> cart() => {
    'storeId': cartStoreId,
    'items': [
      for (final i in cartItems)
        {
          ...i,
          'productName': 'Zurbian',
          'variantName': null,
          'options': [
            for (final id in i['optionIds']! as List<Object?>)
              {
                'optionId': id,
                'name': id == optionSpicy ? 'Spicy' : 'Mild',
                'priceMinor': '0',
              },
          ],
          'unitPriceMinor': '200000',
          'available': true,
          'unavailableReason': null,
        },
    ],
  };

  static Map<String, Object?> quote(
    String id, {
    String payableMinor = '260000',
  }) => {
    'quoteId': id,
    'deliveryWindow': null,
    'cancellationDeadline': null,
    'expiresAt': '2026-11-27T10:15:00.000Z',
    'storeId': storeId,
    'storeName': 'Zurbian House',
    'storeNameAr': 'بيت الزربيان',
    'deliveryProvider': 'WASSEL',
    'currency': 'YER',
    'paymentMethod': 'CASH',
    'onlineAvailable': false,
    'lines': [
      {
        'productId': productId,
        'variantId': null,
        'productName': 'Zurbian',
        'productNameAr': 'زربيان',
        'variantName': null,
        'options': [
          {
            'optionId': optionSpicy,
            'groupName': 'Spice',
            'name': 'Spicy',
            'priceMinor': '0',
          },
        ],
        'quantity': 1,
        'unitPriceMinor': '200000',
        'lineTotalMinor': '200000',
        'discountShareMinor': '0',
      },
    ],
    'itemsSubtotalMinor': '200000',
    'discountMinor': '0',
    'discount': null,
    'promoNotice': null,
    'deliveryFeeMinor': '50000',
    'serviceFeeMinor': '10000',
    'taxMinor': '0',
    'exactPayableMinor': payableMinor,
    'cashRoundingMinor': '0',
    'payableMinor': payableMinor,
  };

  /// A one-hour window on the clock of Aden (UTC+3), as `GET /checkout/windows` gives it.
  static Map<String, Object?> window(
    String localDate,
    int hour, {
    String? cancellationDeadline,
  }) {
    final local = DateTime.parse('${localDate}T00:00:00Z');
    final starts = local.add(Duration(hours: hour - 3));
    String two(int n) => n.toString().padLeft(2, '0');
    return {
      'startsAt': starts.toIso8601String(),
      'endsAt': starts.add(const Duration(hours: 1)).toIso8601String(),
      'timeZone': 'Asia/Aden',
      'localDate': localDate,
      'localStart': '${two(hour)}:00',
      'localEnd': '${two((hour + 1) % 24)}:00',
      'cancellationDeadline':
          cancellationDeadline ??
          starts.subtract(const Duration(hours: 2)).toIso8601String(),
    };
  }

  /// The window as quotes and orders carry it.
  static Map<String, Object?> windowOf(Map<String, Object?> offered) =>
      {...offered}..remove('cancellationDeadline');

  /// What an order of the list says beside its state: store, items, amounts.
  static const listed = <String, Object?>{
    'storeNameAr': 'بيت الزربيان',
    'storeLogoUrl': null,
    'storeIcon': 'restaurant',
    'items': [
      {'name': 'Zurbian', 'nameAr': 'زربيان', 'quantity': 2},
      {'name': 'Tea', 'nameAr': 'شاي', 'quantity': 1},
    ],
    'readyAround': null,
    'currencyExponent': 2,
  };

  static Map<String, Object?> order(String id) => {
    'id': id,
    'orderNumber': '48213907',
    'storeId': storeId,
    'storeName': 'Zurbian House',
    'seller': {'storeName': 'Zurbian House', 'storeNameAr': 'بيت الزربيان'},
    'deliveryProvider': 'WASSEL',
    'status': 'PLACED',
    'customerStatus': 'WAITING_FOR_STORE',
    'courierAssigned': false,
    'deliveryStatus': null,
    'version': 1,
    'paymentMethod': 'CASH',
    'currency': 'YER',
    'confirmedPayableMinor': '260000',
    'pendingAmendment': null,
    'discount': null,
    'items': [
      {
        'orderItemId': 'line-1',
        'productId': productId,
        'variantId': null,
        'productName': 'Zurbian',
        'productNameAr': 'زربيان',
        'variantName': null,
        'options': [
          {'groupName': 'Spice', 'name': 'Spicy', 'priceMinor': '0'},
        ],
        'quantity': 1,
        'unitPriceMinor': '200000',
        'lineTotalMinor': '200000',
        'discountShareMinor': '0',
      },
    ],
    'totals': {
      'itemsSubtotalMinor': '200000',
      'discountMinor': '0',
      'deliveryFeeMinor': '50000',
      'serviceFeeMinor': '10000',
      'taxMinor': '0',
      'exactPayableMinor': '260000',
      'cashRoundingMinor': '0',
      'payableMinor': '260000',
    },
    'address': {
      'label': 'Home',
      'details': 'Crater, near the old market',
      'courierNotes': null,
      'deliveryInstructions': <Object?>[],
      'contactName': null,
      'contactPhone': '+967771234567',
      'location': {'lat': 12.7797, 'lng': 45.0367},
    },
    'notes': null,
    'missingItemsPolicy': null,
    'customerPaysWithMinor': null,
    'customerPaysExact': false,
    'deliveryWindow': null,
    'cancellationDeadline': null,
    'customerCanCancel': true,
    'readyAround': null,
    'cashCheck': null,
    'payment': {
      'method': 'CASH',
      'status': 'PENDING',
      'expectedMinor': '260000',
    },
    'placedAt': '2026-11-27T10:00:00.000Z',
    'acceptanceDeadline': '2026-11-27T10:05:00.000Z',
    'closedReason': null,
    'createdAt': '2026-11-27T10:00:00.000Z',
  };
}
