import 'dart:io';

import 'package:dio/dio.dart';
import 'package:dp_customer/app.dart';
import 'package:dp_customer/core/routing/gate.dart';
import 'package:dp_customer/core/routing/router.dart';
import 'package:dp_customer/features/checkout/checkout_screen.dart';
import 'package:dp_customer/features/later/later_strings.dart';
import 'package:dp_customer/features/orders/order_screens.dart';
import 'package:dp_customer/features/orders/order_tracking.dart';
import 'package:dp_customer/features/shop_providers.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/harness.dart';
import 'support/shop_api.dart';

/// T-ORDER-011, the customer app: choosing a time at checkout, what each refusal leads to, the
/// scheduled order, its cancellation, receipt and notifications. Aden is UTC+3; the phone's own
/// zone never appears in the expected words, so the suite can run under any `TZ`.
void main() {
  setUpAll(() async {
    final font = FontLoader(WasselTheme.fontFamily);
    for (final weight in ['Regular', 'Medium', 'SemiBold', 'Bold']) {
      final bytes = File(
        '../../packages/mobile-core/fonts/ReadexPro-$weight.ttf',
      ).readAsBytesSync();
      font.addFont(Future.value(ByteData.sublistView(bytes)));
    }
    await font.load();
  });

  const orderId = 'order-1';
  const orderPath = '/api/v1/orders/$orderId';
  const quotePath = '/api/v1/checkout/quote';

  // Wednesday 30 December 2026, on the store's clock.
  final one = ShopApi.window('2026-12-30', 13);
  final two = ShopApi.window('2026-12-30', 14);
  const oneEn = 'Wednesday 30 December, 1:00–2:00\u00a0pm';
  const oneAr = 'الأربعاء 30 ديسمبر، من 1:00 إلى 2:00\u00a0م';
  const untilEn = 'Wednesday 30 December, 11:00\u00a0am';
  const t = LaterStrings.en;

  late FakeBackend backend;
  late ShopApi api;

  Future<void> start(
    WidgetTester tester, {
    Locale locale = const Locale('en'),
    void Function(ShopApi api)? before,
    DateTime? now,
  }) async {
    backend = FakeBackend(refreshDelay: Duration.zero);
    api = ShopApi(backend);
    before?.call(api);
    await launch(
      tester,
      backend: backend,
      locale: locale,
      store: signedInStore(),
      overrides: [
        trackingClockProvider.overrideWithValue(
          () => now ?? DateTime.utc(2026, 12, 29, 17),
        ),
      ],
    );
  }

  ProviderContainer providers(WidgetTester tester) =>
      ProviderScope.containerOf(tester.element(find.byType(CustomerApp)));

  Future<void> go(WidgetTester tester, String route) async {
    providers(tester).read(routerProvider).go(route);
    await settle(tester);
  }

  Future<void> press(WidgetTester tester, Finder finder) async {
    await tester.ensureVisible(finder);
    await tester.pump();
    await tester.tap(finder);
    await settle(tester);
  }

  Future<void> key(WidgetTester tester, String name) =>
      press(tester, find.byKey(Key(name)));

  Future<void> pick(WidgetTester tester, Map<String, Object?> window) async {
    final start = DateTime.parse(window['startsAt']! as String);
    await press(
      tester,
      find.byKey(Key('window-${start.toUtc().toIso8601String()}')),
    );
  }

  /// The summary is further down the list than a phone shows.
  Future<void> toSummary(WidgetTester tester) async {
    await tester.scrollUntilVisible(
      find.byKey(const Key('later-summary')),
      200,
      scrollable: find
          .descendant(
            of: find.byType(CheckoutScreen),
            matching: find.byType(Scrollable),
          )
          .first,
    );
    await tester.pump();
  }

  /// A cart with one line, then checkout.
  Future<void> checkout(
    WidgetTester tester, {
    Locale locale = const Locale('en'),
    bool offered = true,
    bool open = true,
    List<Map<String, Object?>>? windows,
    DateTime? now,
  }) async {
    await start(
      tester,
      locale: locale,
      now: now,
      before: (a) {
        a
          ..laterOffered = offered
          ..windows = offered ? windows ?? [one, two] : []
          ..cartStoreId = ShopApi.storeId
          ..cartItems.add({
            'id': 'item-1',
            'productId': ShopApi.productId,
            'variantId': null,
            'optionIds': <Object?>[],
            'quantity': 1,
          });
        if (!open) {
          a.backend.overrides['/api/v1/stores/${ShopApi.storeId}'] = (_) =>
              reply(200, ok(ShopApi.store(ShopApi.storeId, open: false)));
          final priced = a.backend.overrides[quotePath]!;
          a.backend.overrides[quotePath] = (r) =>
              a.body(r)['windowStartsAt'] == null
              ? reply(422, failure('STORE_CLOSED'))
              : priced(r);
        }
      },
    );
    await go(tester, Routes.checkout);
  }

  Future<void> chooseLater(
    WidgetTester tester,
    Map<String, Object?> window,
  ) async {
    await key(tester, 'when-later');
    await pick(tester, window);
  }

  Finder place(String label) => find.widgetWithText(FilledButton, label);

  List<Object?> quotedWindows() => [
    for (final r in sent(backend, quotePath)) body(r)['windowStartsAt'],
  ];

  group('a store that offers no later time', () {
    testWidgets('checkout looks and asks as before', (tester) async {
      await checkout(tester, offered: false);
      expect(find.byKey(const Key('when-panel')), findsNothing);
      expect(find.byKey(const Key('later-summary')), findsNothing);
      expect(find.textContaining(t.later), findsNothing);
      expect(
        body(sent(backend, quotePath).single),
        isNot(contains('windowStartsAt')),
      );
      expect(place(en.placeOrder), findsOneWidget);
    });

    testWidgets('a failing window list changes nothing', (tester) async {
      await start(
        tester,
        before: (a) {
          a.cartStoreId = ShopApi.storeId;
          a.cartItems.add({
            'id': 'item-1',
            'productId': ShopApi.productId,
            'variantId': null,
            'optionIds': <Object?>[],
            'quantity': 1,
          });
          a.backend.overrides['/api/v1/checkout/windows'] = (_) =>
              reply(500, failure('INTERNAL_ERROR'));
        },
      );
      await go(tester, Routes.checkout);
      expect(find.byKey(const Key('when-panel')), findsNothing);
      expect(place(en.placeOrder), findsOneWidget);
    });

    testWidgets('closed now: refused as before, nothing about later', (
      tester,
    ) async {
      await checkout(tester, offered: false, open: false);
      expect(find.text(en.errStoreClosed), findsOneWidget);
      expect(find.byKey(const Key('choose-time')), findsNothing);
      await go(tester, Routes.store(ShopApi.storeId));
      expect(find.text(en.storeNotTakingOrders), findsOneWidget);
      expect(find.text(t.closedTakesLater), findsNothing);
    });
  });

  for (final (locale, strings, words, expected, direction) in [
    (const Locale('en'), en, LaterStrings.en, oneEn, TextDirection.ltr),
    (const Locale('ar'), ar, LaterStrings.ar, oneAr, TextDirection.rtl),
  ]) {
    testWidgets(
      '${locale.languageCode}: choose a time, see it and order for it',
      (tester) async {
        await checkout(tester, locale: locale);
        expect(find.byKey(const Key('when-panel')), findsOneWidget);
        // Now is what the checkout starts with.
        expect(quotedWindows(), [null]);
        expect(find.byKey(const Key('checkout-when')), findsNothing);

        await chooseLater(tester, one);
        expect(quotedWindows().last, one['startsAt']);
        expect(find.text(words.forTime(expected)), findsOneWidget);
        expect(
          Directionality.of(
            tester.element(find.byKey(const Key('when-panel'))),
          ),
          direction,
        );
        await toSummary(tester);
        final moment = locale.languageCode == 'ar'
            ? 'الأربعاء 30 ديسمبر، 11:00\u00a0ص'
            : untilEn;
        expect(
          find.text('${words.freeUntil(moment)} ${words.afterThat}'),
          findsOneWidget,
        );
        await press(tester, place(strings.placeOrder));
        expect(sent(backend, '/api/v1/orders', method: 'POST'), hasLength(1));
        expect(providers(tester).read(laterChoiceProvider), isNull);
      },
    );
  }

  testWidgets('at the shortest notice, cancelling ends at acceptance', (
    tester,
  ) async {
    await checkout(tester, now: DateTime.utc(2026, 12, 30, 8, 30));
    await chooseLater(tester, one);
    await toSummary(tester);
    expect(find.text('${t.freeUntilAccepted} ${t.afterThat}'), findsOneWidget);
  });

  testWidgets('back to now sends no time and drops the words about it', (
    tester,
  ) async {
    await checkout(tester);
    await chooseLater(tester, one);
    await key(tester, 'when-now');
    expect(quotedWindows().last, isNull);
    expect(find.byKey(const Key('checkout-when')), findsNothing);
    expect(find.byKey(const Key('later-summary')), findsNothing);
  });

  testWidgets('another day, past midnight', (tester) async {
    final midnight = ShopApi.window('2026-12-31', 0);
    await checkout(tester, windows: [one, midnight]);
    await key(tester, 'when-later');
    await key(tester, 'day-2026-12-31');
    await pick(tester, midnight);
    expect(
      find.text(t.forTime('Thursday 31 December, 12:00–1:00\u00a0am')),
      findsOneWidget,
    );
  });

  testWidgets('closed now: ordered for later, never for now', (tester) async {
    await checkout(tester, open: false);
    expect(find.text(t.closedChoose), findsOneWidget);
    expect(find.text(t.closedOrderWhenOpen), findsOneWidget);
    expect(find.byKey(const Key('order-now-instead')), findsNothing);
    expect(place(en.placeOrder), findsNothing);

    await pick(tester, one);
    expect(find.text(t.forTime(oneEn)), findsOneWidget);
    final now = tester.widget<RadioListTile<bool>>(
      find.byKey(const Key('when-now')),
    );
    expect(now.enabled, isFalse);
    expect(place(en.placeOrder), findsOneWidget);
  });

  testWidgets('the store page says a closed store takes later orders', (
    tester,
  ) async {
    await checkout(tester, open: false);
    await go(tester, Routes.store(ShopApi.storeId));
    expect(find.text(t.closedTakesLater), findsOneWidget);
  });

  group('refused when ordering', () {
    Future<void> refused(
      WidgetTester tester,
      String code, {
      required String message,
      required bool picker,
      List<Map<String, Object?>>? after,
    }) async {
      await checkout(tester);
      await chooseLater(tester, one);
      if (after != null) api.windows = after;
      api.placeRefusals.add(() => reply(422, failure(code)));
      await press(tester, place(en.placeOrder));

      expect(find.byKey(const Key('choose-time')), findsOneWidget);
      expect(find.text(message), findsOneWidget);
      expect(place(en.placeOrder), findsNothing);
      expect(
        find.byKey(const Key('window-2026-12-30T11:00:00.000Z')),
        picker ? findsOneWidget : findsNothing,
      );
      expect(find.byKey(const Key('order-now-instead')), findsOneWidget);
      // The cart is as it was.
      expect(api.cartItems, hasLength(1));
      expect(sent(backend, '/api/v1/cart', method: 'DELETE'), isEmpty);
      expect(providers(tester).read(laterChoiceProvider), isNull);
    }

    testWidgets('the time is full: the list is read again', (tester) async {
      await refused(
        tester,
        'DELIVERY_WINDOW_FULL',
        message: t.windowFull,
        picker: true,
        after: [two],
      );
      expect(
        find.byKey(const Key('window-2026-12-30T10:00:00.000Z')),
        findsNothing,
      );
      await pick(tester, two);
      expect(
        find.text(t.forTime('Wednesday 30 December, 2:00–3:00\u00a0pm')),
        findsOneWidget,
      );
    });

    testWidgets('the time became too soon', (tester) async {
      await refused(
        tester,
        'DELIVERY_WINDOW_UNAVAILABLE',
        message: t.windowUnavailable,
        picker: true,
      );
    });

    testWidgets('no completed order yet', (tester) async {
      await refused(
        tester,
        'CASH_LATER_ORDER_NOT_ELIGIBLE',
        message: t.cashNotEligible,
        picker: false,
      );
      await key(tester, 'order-now-instead');
      expect(quotedWindows().last, isNull);
      expect(place(en.placeOrder), findsOneWidget);
    });

    testWidgets('too many later orders open', (tester) async {
      await refused(
        tester,
        'LATER_ORDER_LIMIT',
        message: t.laterLimit,
        picker: false,
      );
      expect(find.byKey(const Key('choose-my-orders')), findsOneWidget);
    });

    testWidgets('cash is not available for later', (tester) async {
      await refused(
        tester,
        'PAYMENT_METHOD_UNAVAILABLE',
        message: t.cashOnly,
        picker: false,
      );
    });

    testWidgets('the store stopped offering it', (tester) async {
      await checkout(tester);
      await chooseLater(tester, one);
      api
        ..laterOffered = false
        ..windows = [];
      api.placeRefusals.add(
        () => reply(422, failure('LATER_ORDERS_UNAVAILABLE')),
      );
      await press(tester, place(en.placeOrder));
      expect(find.text(t.laterUnavailable), findsOneWidget);
      expect(find.text(t.chooseTitle), findsNothing);
      await key(tester, 'order-now-instead');
      expect(find.byKey(const Key('when-panel')), findsNothing);
      expect(place(en.placeOrder), findsOneWidget);
    });
  });

  testWidgets('full while choosing: no order button until another time', (
    tester,
  ) async {
    await checkout(tester);
    await key(tester, 'when-later');
    backend.overrides[quotePath] = (_) =>
        reply(422, failure('DELIVERY_WINDOW_FULL'));
    await pick(tester, one);
    expect(find.text(t.windowFull), findsOneWidget);
    expect(place(en.placeOrder), findsNothing);
  });

  testWidgets('offline while choosing keeps what is shown', (tester) async {
    await checkout(tester);
    await key(tester, 'when-later');
    backend.overrides[quotePath] = (r) => throw DioException(
      requestOptions: r,
      type: DioExceptionType.connectionError,
    );
    await pick(tester, one);
    expect(find.text(en.errOffline), findsOneWidget);
    expect(find.byKey(const Key('checkout-when')), findsNothing);
    expect(place(en.placeOrder), findsOneWidget);
  });

  group('a price that changed while ordering', () {
    Future<void> changed(WidgetTester tester, Object? window) async {
      await checkout(tester);
      await chooseLater(tester, one);
      backend.overrides['/api/v1/checkout/quotes/fresh'] = (_) => reply(
        200,
        ok({
          ...ShopApi.quote('fresh', payableMinor: '275000'),
          'deliveryWindow': window,
        }),
      );
      api.placeRefusals.add(
        () => reply(
          409,
          failure(
            'QUOTE_CHANGED',
            details: [
              {'field': 'quoteId', 'issue': 'fresh'},
            ],
          ),
        ),
      );
      await press(tester, place(en.placeOrder));
    }

    testWidgets('the same time is shown again to confirm', (tester) async {
      await changed(tester, ShopApi.windowOf(one));
      expect(find.text(en.quoteChanged), findsOneWidget);
      expect(find.text(t.forTime(oneEn)), findsOneWidget);
      expect(place(en.placeOrder), findsOneWidget);
    });

    testWidgets('a price for now is never confirmed instead', (tester) async {
      await changed(tester, null);
      expect(find.text(t.choiceGone), findsOneWidget);
      expect(place(en.placeOrder), findsNothing);
    });
  });

  testWidgets('leaving checkout keeps the time, and checks it again', (
    tester,
  ) async {
    await checkout(tester);
    await chooseLater(tester, one);

    await go(tester, Routes.home);
    await go(tester, Routes.checkout);
    expect(quotedWindows().last, one['startsAt']);
    expect(find.text(t.forTime(oneEn)), findsOneWidget);

    await go(tester, Routes.home);
    api.windows = [two];
    await go(tester, Routes.checkout);
    expect(find.text(t.choiceGone), findsOneWidget);
    expect(place(en.placeOrder), findsNothing);
  });

  testWidgets('another address keeps the chosen time, when it is still free', (
    tester,
  ) async {
    await checkout(tester);
    api.addresses.add(ShopApi.address('addr-2', 'Work'));
    providers(tester).invalidate(addressesProvider);
    await settle(tester);
    await chooseLater(tester, one);

    // Choosing the time scrolled the address out of the list.
    await tester.drag(
      find.byKey(const Key('when-panel')),
      const Offset(0, 600),
    );
    await settle(tester);
    await key(tester, 'checkout-change-address');
    await press(tester, find.text('Work'));
    final last = body(sent(backend, quotePath).last);
    expect(last['addressId'], 'addr-2');
    expect(last['windowStartsAt'], one['startsAt']);
    expect(find.text(t.forTime(oneEn)), findsOneWidget);
    expect(place(en.placeOrder), findsOneWidget);
  });

  /// An order for later as the server reports it.
  Map<String, Object?> later({
    String status = 'ACCEPTED',
    String customerStatus = 'SCHEDULED',
    bool canCancel = true,
    Map<String, Object?>? window,
    String deadline = '2026-12-30T08:00:00.000Z',
    String accepts = '2026-12-30T05:30:00.000Z',
  }) => {
    ...ShopApi.order(orderId),
    'status': status,
    'customerStatus': customerStatus,
    'deliveryWindow': ShopApi.windowOf(window ?? one),
    'cancellationDeadline': deadline,
    'acceptanceDeadline': accepts,
    'customerCanCancel': canCancel,
  };

  Future<void> order(
    WidgetTester tester,
    Map<String, Object?> Function() served, {
    Locale locale = const Locale('en'),
  }) async {
    await start(tester, locale: locale);
    backend.overrides[orderPath] = (_) => reply(200, ok(served()));
    await go(tester, Routes.order(orderId));
  }

  group('the order', () {
    testWidgets('waiting: says by when the store answers, next morning', (
      tester,
    ) async {
      await order(
        tester,
        () => later(status: 'PLACED', customerStatus: 'WAITING_FOR_STORE'),
      );
      expect(find.text(en.orderStatus('WAITING_FOR_STORE')), findsOneWidget);
      expect(find.text(oneEn), findsOneWidget);
      expect(
        find.text(t.answerBy('Wednesday 30 December, 8:30\u00a0am')),
        findsOneWidget,
      );
      expect(find.byKey(const Key('cancel-order')), findsOneWidget);
    });

    for (final (locale, words, window) in [
      (const Locale('en'), LaterStrings.en, oneEn),
      (const Locale('ar'), LaterStrings.ar, oneAr),
    ]) {
      testWidgets('${locale.languageCode}: scheduled, in words', (
        tester,
      ) async {
        await order(tester, later, locale: locale);
        expect(find.text(words.scheduledFor(window)), findsOneWidget);
        expect(find.text(window), findsOneWidget);
      });
    }

    testWidgets('before the deadline it can be cancelled', (tester) async {
      var cancelled = false;
      await order(
        tester,
        () => cancelled
            ? later(
                status: 'CANCELLED',
                customerStatus: 'CANCELLED',
                canCancel: false,
              )
            : later(),
      );
      backend.overrides['$orderPath/cancel'] = (_) {
        cancelled = true;
        return reply(
          200,
          ok({
            'orderId': orderId,
            'storeId': ShopApi.storeId,
            'from': 'ACCEPTED',
            'to': 'CANCELLED',
            'version': 3,
          }),
        );
      };
      expect(
        find.text('${t.cancelUntil(untilEn)} ${t.afterThat}'),
        findsOneWidget,
      );
      await key(tester, 'cancel-order');
      await key(tester, 'cancel-confirm');
      final request = sent(backend, '$orderPath/cancel').single;
      expect(body(request)['expectedStatus'], 'ACCEPTED');
      expect(find.text(en.orderStatus('CANCELLED')), findsOneWidget);
    });

    testWidgets('after the deadline there is no button, only support', (
      tester,
    ) async {
      await order(tester, () => later(canCancel: false));
      expect(find.byKey(const Key('cancel-order')), findsNothing);
      expect(find.text(t.cancelEnded), findsOneWidget);
    });

    testWidgets('being prepared: cancelling is through support', (
      tester,
    ) async {
      await order(
        tester,
        () => later(
          status: 'PREPARING',
          customerStatus: 'BEING_PREPARED',
          canCancel: false,
        ),
      );
      expect(find.byKey(const Key('cancel-order')), findsNothing);
      expect(find.text(t.cancelEnded), findsOneWidget);
    });

    for (final (code, message) in [
      ('CANCELLATION_DEADLINE_PASSED', t.deadlinePassed),
      ('DELIVERY_ALREADY_PICKED_UP', t.pickedUp),
    ]) {
      testWidgets('refused with $code', (tester) async {
        var canCancel = true;
        await order(tester, () => later(canCancel: canCancel));
        backend.overrides['$orderPath/cancel'] = (_) {
          canCancel = false;
          return reply(409, failure(code));
        };
        await key(tester, 'cancel-order');
        await key(tester, 'cancel-confirm');
        expect(find.text(message), findsOneWidget);
        expect(find.byKey(const Key('cancel-order')), findsNothing);
      });
    }

    testWidgets('window fields it cannot read never break the screen', (
      tester,
    ) async {
      await order(
        tester,
        () => {
          ...later(),
          'deliveryWindow': {...ShopApi.windowOf(one), 'localStart': 'soon'},
          'cancellationDeadline': null,
        },
      );
      expect(find.text(t.scheduled), findsOneWidget);
      expect(tester.takeException(), isNull);
    });

    testWidgets('a status from a newer server never breaks the screen', (
      tester,
    ) async {
      await order(
        tester,
        () => later(status: 'ON_HOLD', customerStatus: 'ON_HOLD'),
      );
      expect(find.byKey(const Key('cancel-order')), findsNothing);
      expect(tester.takeException(), isNull);
    });

    testWidgets('a missing key is an error to retry, not a crash', (
      tester,
    ) async {
      await order(tester, () => later()..remove('deliveryWindow'));
      expect(find.text(en.retry), findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  });

  for (final (locale, words, window) in [
    (const Locale('ar'), LaterStrings.ar, oneAr),
    (const Locale('en'), LaterStrings.en, oneEn),
  ]) {
    testWidgets('${locale.languageCode}: the receipt names the time', (
      tester,
    ) async {
      await start(tester, locale: locale);
      backend.overrides['$orderPath/receipt'] = (_) => reply(
        200,
        ok({
          'number': '#48213907',
          'currency': 'YER',
          'currencyExponent': 2,
          'timeZone': 'Asia/Aden',
          'orderedAt': '2026-12-29T17:00:00.000Z',
          'orderedAtLocal': '2026-12-29 20:00',
          'deliveredAt': '2026-12-30T10:15:00.000Z',
          'deliveredAtLocal': '2026-12-30 13:15',
          'deliveryWindow': ShopApi.windowOf(one),
          'seller': {
            'storeName': 'Zurbian House',
            'storeNameAr': null,
            'merchantName': 'Zurbian Company',
            'merchantNameAr': null,
          },
          'deliveredBy': 'WASSEL',
          'items': <Object?>[],
          'discount': null,
          'totals': {
            'itemsSubtotalMinor': '200000',
            'discountMinor': '0',
            'deliveryFeeMinor': '50000',
            'serviceFeeMinor': '10000',
            'taxMinor': '0',
            'cashRoundingMinor': '0',
            'payableMinor': '260000',
          },
          'payment': {'method': 'CASH', 'paidMinor': '260000'},
          'refunds': <Object?>[],
          'support': null,
        }),
      );
      await go(tester, Routes.receipt(orderId));
      expect(find.text(words.chosenDeliveryTime), findsOneWidget);
      expect(find.text(window), findsOneWidget);
    });
  }

  testWidgets('the list and the home card name the time', (tester) async {
    await start(tester);
    Map<String, Object?> row(String id, String status, String customerStatus) =>
        {
          'id': id,
          'orderNumber': '48213907',
          'storeId': ShopApi.storeId,
          'storeName': 'Zurbian House',
          'status': status,
          'customerStatus': customerStatus,
          'deliveryWindow': ShopApi.windowOf(one),
          'currency': 'YER',
          'payableMinor': '260000',
          'confirmedPayableMinor': '260000',
          ...ShopApi.listed,
          'createdAt': '2026-12-29T17:00:00.000Z',
        };
    backend.overrides['/api/v1/orders'] = (_) => reply(
      200,
      ok([
        row('order-1', 'ACCEPTED', 'SCHEDULED'),
        row('order-2', 'PLACED', 'WAITING_FOR_STORE'),
      ]),
    );
    await go(tester, Routes.orders);
    expect(find.text(t.scheduledFor(oneEn)), findsOneWidget);
    expect(find.text(t.forTime(oneEn)), findsOneWidget);
  });

  testWidgets('the home card shows a scheduled order with its time', (
    tester,
  ) async {
    await start(
      tester,
      before: (a) => a.backend.overrides['/api/v1/orders'] = (_) => reply(
        200,
        ok([
          {
            'id': orderId,
            'orderNumber': '48213907',
            'storeId': ShopApi.storeId,
            'storeName': 'Zurbian House',
            'status': 'ACCEPTED',
            'customerStatus': 'SCHEDULED',
            'deliveryWindow': ShopApi.windowOf(one),
            'currency': 'YER',
            'payableMinor': '260000',
            'confirmedPayableMinor': '260000',
            ...ShopApi.listed,
            'createdAt': '2026-12-29T17:00:00.000Z',
          },
        ]),
      ),
    );
    expect(find.text(t.scheduledFor(oneEn)), findsOneWidget);
  });

  testWidgets('the two notifications are listed and open the order', (
    tester,
  ) async {
    await start(tester);
    Map<String, Object?> notification(String id, String type) => {
      'id': id,
      'type': type,
      'data': {'orderId': orderId},
      'readAt': '2026-12-29T17:00:00.000Z',
      'createdAt': '2026-12-29T17:00:00.000Z',
    };
    backend.overrides['/api/v1/me/notifications'] = (_) => reply(
      200,
      ok({
        'items': [
          notification('n-1', 'ORDER_SCHEDULED_ACCEPTED'),
          notification('n-2', 'ORDER_MAY_BE_LATE'),
        ],
        'unreadCount': 0,
        'nextCursor': null,
      }),
    );
    backend.overrides[orderPath] = (_) => reply(200, ok(later()));
    await go(tester, Routes.notifications);
    expect(find.text(t.mayBeLate), findsOneWidget);
    await press(tester, find.text(t.scheduledAccepted));
    expect(find.byKey(const Key('order-window')), findsOneWidget);
  });

  group('large text on a small phone', () {
    for (final (locale, strings) in [
      (const Locale('ar'), ar),
      (const Locale('en'), en),
    ]) {
      testWidgets('${locale.languageCode}: checkout and the chooser', (
        tester,
      ) async {
        tester.view
          ..devicePixelRatio = 1
          ..physicalSize = const Size(320, 568);
        tester.platformDispatcher.textScaleFactorTestValue = 2;
        addTearDown(tester.view.reset);
        addTearDown(tester.platformDispatcher.clearAllTestValues);
        await checkout(tester, locale: locale);
        await chooseLater(tester, one);
        expect(tester.takeException(), isNull);
        api.placeRefusals.add(
          () => reply(422, failure('DELIVERY_WINDOW_FULL')),
        );
        await press(tester, place(strings.placeOrder));
        expect(find.byKey(const Key('choose-time')), findsOneWidget);
        expect(tester.takeException(), isNull);
        await go(tester, Routes.order(orderId));
        backend.overrides[orderPath] = (_) => reply(200, ok(later()));
        providers(tester).invalidate(orderProvider(orderId));
        await settle(tester);
        await tester.ensureVisible(find.byKey(const Key('cancel-order')));
        expect(tester.takeException(), isNull);
      });
    }
  });
}
