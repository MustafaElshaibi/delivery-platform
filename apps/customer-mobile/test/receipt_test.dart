import 'package:dio/dio.dart' show ResponseBody;
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'package:dp_customer/core/external_apps.dart';
import 'package:dp_customer/core/routing/gate.dart';
import 'package:dp_customer/core/routing/router.dart';
import 'package:dp_customer/features/orders/receipt_strings.dart';

import 'support/harness.dart';
import 'support/shop_api.dart';

class _PdfLog implements PdfOutput {
  final log = <String>[];

  @override
  Future<void> print(Uint8List pdf, String fileName) async =>
      log.add('print $fileName $pdf');

  @override
  Future<void> share(Uint8List pdf, String fileName) async =>
      log.add('share $fileName $pdf');
}

/// T-ORDER-014: who sells and delivers on the order screen, and the receipt of a delivered order.
void main() {
  const orderId = 'order-1';
  const path = '/api/v1/orders/$orderId';

  final receipt = <String, Object?>{
    'number': '#6789AB',
    'currency': 'YER',
    'currencyExponent': 2,
    'timeZone': 'Asia/Aden',
    'orderedAt': '2027-02-07T10:00:00.000Z',
    'orderedAtLocal': '2027-02-07 13:00',
    'deliveredAt': '2027-02-07T11:00:00.000Z',
    'deliveredAtLocal': '2027-02-07 14:00',
    'deliveryWindow': null,
    'seller': {
      'storeName': 'Zurbian House',
      'storeNameAr': 'بيت الزربيان',
      'merchantName': 'Zurbian Company',
      'merchantNameAr': null,
    },
    'deliveredBy': 'STORE',
    'items': [
      {
        'productName': 'Zurbian',
        'productNameAr': 'زربيان',
        'variantName': null,
        'options': [
          {'groupName': 'Extras', 'name': 'Cheese', 'priceMinor': '20000'},
        ],
        'quantity': 2,
        'unitPriceMinor': '100000',
        'lineTotalMinor': '240000',
      },
    ],
    'discount': {'label': 'Lunch', 'labelAr': 'غداء', 'amountMinor': '10000'},
    'totals': {
      'itemsSubtotalMinor': '240000',
      'discountMinor': '10000',
      'deliveryFeeMinor': '50050',
      'serviceFeeMinor': '0',
      'taxMinor': '0',
      'cashRoundingMinor': '-50',
      'payableMinor': '280000',
    },
    'payment': {'method': 'CASH', 'paidMinor': '270000'},
    'refunds': [
      {'amountMinor': '5000', 'refundedAtLocal': '2027-02-08 09:00'},
    ],
    'support': {'phone': '+967770000000', 'email': null},
  };

  late FakeBackend shop;
  late _PdfLog pdfs;

  Future<void> open(
    WidgetTester tester, {
    required String status,
    Locale locale = const Locale('ar'),
    String provider = 'STORE',
  }) async {
    final backend = FakeBackend(refreshDelay: Duration.zero);
    ShopApi(backend);
    backend.overrides[path] = (_) => reply(
      200,
      ok({
        ...ShopApi.order(orderId),
        'status': status,
        'customerStatus': status == 'COMPLETED'
            ? 'DELIVERED'
            : 'WAITING_FOR_STORE',
        'deliveryProvider': provider,
      }),
    );
    backend.overrides['$path/receipt'] = (_) => reply(200, ok(receipt));
    shop = backend;
    pdfs = _PdfLog();
    await launch(
      tester,
      backend: backend,
      store: signedInStore(),
      locale: locale,
      overrides: [pdfOutputProvider.overrideWithValue(pdfs)],
    );
    final app = tester.element(find.byType(Scaffold).first);
    ProviderScope.containerOf(app)
        .read(routerProvider)
        .go(Routes.order(orderId));
    await settle(tester);
  }

  Future<void> show(WidgetTester tester, Finder finder) async {
    await tester.scrollUntilVisible(
      finder,
      200,
      scrollable: find.byType(Scrollable).first,
    );
    await tester.ensureVisible(finder);
    await settle(tester);
  }

  testWidgets('an open order names the seller and delivery, no receipt', (
    tester,
  ) async {
    await open(
      tester,
      status: 'PLACED',
      locale: const Locale('en'),
      provider: 'STORE_OR_WASSEL',
    );
    expect(find.text('Sold by: Zurbian House'), findsOneWidget);
    expect(find.text('Delivered by the store or Wassel'), findsOneWidget);
    expect(find.byKey(const Key('open-receipt')), findsNothing);
  });

  for (final (language, strings, other) in [
    ('ar', ReceiptStrings.ar, ReceiptStrings.en),
    ('en', ReceiptStrings.en, ReceiptStrings.ar),
  ]) {
    testWidgets('the receipt opens in $language, switches and copies', (
      tester,
    ) async {
      String? copied;
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.platform,
        (call) async {
          if (call.method == 'Clipboard.setData') {
            copied = (call.arguments as Map)['text'] as String;
          }
          return null;
        },
      );
      addTearDown(
        () => tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
          SystemChannels.platform,
          null,
        ),
      );
      await open(tester, status: 'COMPLETED', locale: Locale(language));
      await show(tester, find.byKey(const Key('open-receipt')));
      await tapKey(tester, 'open-receipt');

      expect(find.text('\u2066#6789AB\u2069'), findsOneWidget);
      expect(find.text(strings.storeCourier), findsOneWidget);
      expect(find.text(strings.notTaxInvoice), findsOneWidget);
      expect(find.textContaining('2,800.00 YER'), findsOneWidget);
      expect(find.text(strings.serviceFee), findsNothing);
      expect(find.text(strings.tax), findsNothing);

      await show(tester, find.byKey(const Key('receipt-copy')));
      await tapKey(tester, 'receipt-copy');
      expect(copied, contains('${strings.number}: \u2066#6789AB\u2069'));
      expect(copied, contains(strings.notTaxInvoice));
      expect(copied, contains('${strings.total}: \u20662,800.00 YER\u2069'));
      expect(copied, contains(language == 'ar' ? 'زربيان' : 'Zurbian'));

      await tapKey(tester, 'receipt-language');
      expect(find.text(other.notTaxInvoice), findsOneWidget);
      expect(find.text(strings.notTaxInvoice), findsNothing);
      final shown = tester.element(find.text(other.notTaxInvoice));
      expect(
        Directionality.of(shown),
        language == 'ar' ? TextDirection.ltr : TextDirection.rtl,
      );
    });
  }

  testWidgets('the receipt is printed or shared as the PDF of the server', (
    tester,
  ) async {
    await open(tester, status: 'COMPLETED', locale: const Locale('en'));
    shop.overrides['$path/receipt/file'] = (_) => ResponseBody.fromBytes(
      [37, 80, 68, 70],
      200,
      headers: {
        'content-type': ['application/pdf'],
      },
    );
    await show(tester, find.byKey(const Key('open-receipt')));
    await tapKey(tester, 'open-receipt');

    await show(tester, find.byKey(const Key('receipt-print')));
    await tapKey(tester, 'receipt-print');
    await tapKey(tester, 'receipt-language');
    await show(tester, find.byKey(const Key('receipt-share')));
    await tapKey(tester, 'receipt-share');

    expect(pdfs.log, [
      'print wassel-receipt-6789AB.pdf [37, 80, 68, 70]',
      'share wassel-receipt-6789AB.pdf [37, 80, 68, 70]',
    ]);
    // In the language the receipt is shown in, not the app's.
    expect(
      sent(
        shop,
        '$path/receipt/file',
      ).map((r) => r.queryParameters['language']),
      ['en', 'ar'],
    );
  });

  testWidgets('a PDF that cannot be made is said, and can be tried again', (
    tester,
  ) async {
    await open(tester, status: 'COMPLETED', locale: const Locale('en'));
    shop.overrides['$path/receipt/file'] = (_) =>
        reply(500, {'success': false});
    await show(tester, find.byKey(const Key('open-receipt')));
    await tapKey(tester, 'open-receipt');
    await show(tester, find.byKey(const Key('receipt-print')));
    await tapKey(tester, 'receipt-print');

    expect(pdfs.log, isEmpty);
    expect(find.text(ReceiptStrings.en.pdfFailed), findsOneWidget);
    expect(
      tester
          .widget<FilledButton>(find.byKey(const Key('receipt-print')))
          .onPressed,
      isNotNull,
    );
  });

  for (final locale in const [Locale('ar'), Locale('en')]) {
    for (final dark in [false, true]) {
      testWidgets('200% text on a small phone, ${locale.languageCode}, '
          '${dark ? 'dark' : 'light'}', (tester) async {
        tester.platformDispatcher.textScaleFactorTestValue = 2;
        addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
        tester.platformDispatcher.platformBrightnessTestValue = dark
            ? Brightness.dark
            : Brightness.light;
        addTearDown(tester.platformDispatcher.clearPlatformBrightnessTestValue);
        await open(tester, status: 'COMPLETED', locale: locale);
        tester.view.physicalSize = const Size(320, 568);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.reset);
        await settle(tester);
        await show(tester, find.byKey(const Key('open-receipt')));
        await tapKey(tester, 'open-receipt');
        await show(tester, find.byKey(const Key('receipt-copy')));
        // Any overflow fails the test by itself.
        expect(tester.takeException(), isNull);
      });
    }
  }
}
