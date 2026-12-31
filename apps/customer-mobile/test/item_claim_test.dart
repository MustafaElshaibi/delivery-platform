import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:dp_customer/core/providers.dart';
import 'package:dp_customer/core/routing/gate.dart';
import 'package:dp_customer/core/routing/router.dart';
import 'package:dp_customer/features/orders/claim_repository.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/photo.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/harness.dart';
import 'support/shop_api.dart';

/// T-PAYMENT-009: report a wrong or missing item with a photo, and answer a replacement offer.
/// What may be reported and every amount come from the scripted server.
class _Picker implements PhotoPicker {
  @override
  Future<Uint8List?> pick(PhotoSource source) async => Uint8List.fromList([
    0xff, 0xd8, 0xff, 0xe0, //
    ...List.filled(16, 1),
  ]);

  @override
  Future<Uint8List?> retrieveLost() async => null;
}

class _Storage implements HttpClientAdapter {
  int puts = 0;

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    puts++;
    await requestStream?.drain<void>();
    return ResponseBody.fromString('', 200);
  }

  @override
  void close({bool force = false}) {}
}

void main() {
  const orderId = 'order-1';
  const path = '/api/v1/orders/$orderId';
  const fileId = '00000000-0000-4000-8000-000000000001';

  late bool canClaim;
  late List<Map<String, Object?>> claims;
  late List<RequestOptions> sent;
  late _Storage storage;

  Map<String, Object?> claim({
    String status = 'OPEN',
    Map<String, Object?>? replacement,
  }) => {
    'id': 'claim-1',
    'orderId': orderId,
    'orderNumber': '48213907',
    'kind': 'MISSING',
    'status': status,
    'wholeOrder': false,
    'createdAt': '2026-12-30T10:00:00.000Z',
    'answersDueAt': '2026-12-31T10:00:00.000Z',
    'currency': 'YER',
    'note': null,
    'items': [
      {
        'orderItemId': 'line-1',
        'name': 'Zurbian',
        'nameAr': 'زربيان',
        'variantName': null,
        'quantity': 1,
        'amountMinor': '200000',
      },
    ],
    'result': null,
    'refundAmountMinor': null,
    'refundState': null,
    'replacement': replacement,
  };

  Future<void> open(WidgetTester tester) async {
    final backend = FakeBackend(refreshDelay: Duration.zero);
    ShopApi(backend);
    sent = [];
    storage = _Storage();
    backend.overrides[path] = (_) => reply(
      200,
      ok({
        ...ShopApi.order(orderId),
        'status': 'COMPLETED',
        'customerStatus': 'DELIVERED',
      }),
    );
    backend.overrides['$path/claims'] = (o) {
      if (o.method == 'POST') {
        sent.add(o);
        canClaim = false;
        claims = [claim()];
        return Future.value(reply(201, ok(claims.single)));
      }
      return Future.value(
        reply(
          200,
          ok({
            'canClaim': canClaim,
            'reason': canClaim ? null : 'NOTHING_LEFT',
            'deadline': '2026-12-31T10:00:00.000Z',
            'currency': 'YER',
            'items': [
              {
                'orderItemId': 'line-1',
                'name': 'Zurbian',
                'nameAr': 'زربيان',
                'variantName': null,
                'quantity': 2,
                'claimableQuantity': canClaim ? 2 : 0,
              },
            ],
            'claims': claims,
          }),
        ),
      );
    };
    backend.overrides['$path/claims/claim-1/replacement-response'] = (o) {
      sent.add(o);
      claims = [claim(status: 'REPLACEMENT_ACCEPTED')];
      return Future.value(reply(200, ok(claims.single)));
    };
    backend.overrides['/api/v1/files/uploads'] = (_) => Future.value(
      reply(
        201,
        ok({
          'fileId': fileId,
          'uploadUrl': 'http://storage.test/put',
          'method': 'PUT',
          'headers': {'Content-Type': 'image/jpeg'},
          'expiresAt': '2026-12-30T11:00:00.000Z',
        }),
      ),
    );
    backend.overrides['/api/v1/files/$fileId/complete'] = (_) => Future.value(
      reply(
        200,
        ok({
          'id': fileId,
          'purpose': 'ITEM_CLAIM_PHOTO',
          'isPublic': false,
          'status': 'READY',
          'contentType': 'image/jpeg',
          'sizeBytes': 20,
          'sha256': null,
          'originalName': null,
          'ownerId': 'u-1',
          'createdAt': '2026-12-30T10:00:00.000Z',
          'completedAt': '2026-12-30T10:00:01.000Z',
          'url': null,
          'urlExpiresAt': null,
        }),
      ),
    );
    await launch(
      tester,
      backend: backend,
      locale: const Locale('en'),
      store: signedInStore(),
      overrides: [
        photoPickerProvider.overrideWithValue(_Picker()),
        claimUploadProvider.overrideWith(
          (ref) => SignedUpload(
            ref.watch(mobileApiProvider).config,
            adapter: storage,
          ),
        ),
      ],
    );
    final app = tester.element(find.byType(Scaffold).first);
    ProviderScope.containerOf(app)
        .read(routerProvider)
        .go(Routes.order(orderId));
    await settle(tester);
  }

  Future<void> press(WidgetTester tester, String key) async {
    final finder = find.byKey(Key(key));
    await tester.ensureVisible(finder);
    await settle(tester);
    await tester.tap(finder);
    await settle(tester);
  }

  setUp(() {
    canClaim = true;
    claims = [];
  });

  testWidgets('reports a missing item with a photo', (tester) async {
    await open(tester);
    await press(tester, 'claim-start');
    await press(tester, 'claim-send');
    expect(find.text('Choose at least one item.'), findsOneWidget);
    await press(tester, 'claim-more-line-1');
    await press(tester, 'claim-send');
    expect(find.text('Add a photo.'), findsOneWidget);
    await press(tester, 'claim-camera');
    await press(tester, 'claim-send');
    final request = sent.single;
    expect(jsonDecode(jsonEncode(body(request))), {
      'kind': 'MISSING',
      'photoFileId': fileId,
      'items': [
        {'orderItemId': 'line-1', 'quantity': 1},
      ],
    });
    expect(request.headers['Idempotency-Key'], isNotNull);
    expect(storage.puts, 1);
    expect(find.byKey(const Key('claim-status')), findsOneWidget);
    expect(find.byKey(const Key('claim-start')), findsNothing);
  });

  testWidgets('accepts the store’s offer to send the item', (tester) async {
    canClaim = false;
    claims = [
      claim(
        status: 'REPLACEMENT_OFFERED',
        replacement: {
          'note': null,
          'offeredAt': '2026-12-30T10:30:00.000Z',
          'accepted': null,
          'outcome': null,
        },
      ),
    ];
    await open(tester);
    await press(tester, 'claim-accept');
    expect(body(sent.single), {'accept': true});
    expect(find.text('Did the item arrive?'), findsOneWidget);
  });
}
