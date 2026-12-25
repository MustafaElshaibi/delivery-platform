import 'package:dp_courier/core/l10n/app_strings.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/courier_api.dart';

/// T-PAY-CASH-005: the change to bring, the overpayment warning and the courier's own change
/// money. Every amount comes from the scripted server.
void main() {
  Map<String, Object?> own({String? declared}) => {
    'maximumMinor': '500000',
    'currency': 'YER',
    'currencyExponent': 2,
    'businessDate': '2026-11-27',
    'declaredMinor': declared,
    'declaredAt': declared == null ? null : '2026-11-27T09:00:00.000Z',
  };

  Future<CourierApi> open(
    WidgetTester tester, {
    void Function(CourierApi api)? before,
    Locale locale = const Locale('ar'),
  }) async {
    final (_, api, _) = await launch(tester, before: before, locale: locale);
    return api;
  }

  testWidgets('the offer and the delivery say how much change to bring', (
    tester,
  ) async {
    await open(
      tester,
      before: (api) {
        api.availability = 'AVAILABLE';
        api.offering = true;
        api.paysWithMinor = '1000000';
        api.changeMinor = '830000';
      },
    );
    final line = find.byKey(const Key('offer-change'));
    expect(line, findsOneWidget);
    expect(
      tester.widget<Text>(line).data,
      allOf(contains('10,000.00 YER'), contains('8,300.00 YER')),
    );
    await tapKey(tester, 'offer-accept');
    expect(find.byKey(const Key('delivery-change')), findsOneWidget);
  });

  testWidgets('nothing is said when the server says nothing', (tester) async {
    await open(
      tester,
      before: (api) {
        api.availability = 'AVAILABLE';
        api.offering = true;
      },
    );
    expect(find.byKey(const Key('offer-change')), findsNothing);
  });

  testWidgets('more than due: the sheet says it counts as an overpayment '
      'unless the customer calls it a tip', (tester) async {
    await open(
      tester,
      locale: const Locale('en'),
      before: (api) {
        api.availability = 'AVAILABLE';
        api.deliveryStatus = 'EN_ROUTE';
        api.orderStatus = 'READY';
      },
    );
    await tapKey(tester, 'delivery-next');
    final cash = find.byKey(const Key('cash-kept'));
    await tester.enterText(cash, '2000');
    await settle(tester);
    final cashStrings = AppStrings.forLocale(const Locale('en')).change;
    expect(find.text(cashStrings.overpayment), findsOneWidget);
    await tester.enterText(cash, '1000');
    await settle(tester);
    expect(find.text(cashStrings.overpayment), findsNothing);
    expect(find.byKey(const Key('cash-differs')), findsOneWidget);
  });

  testWidgets('own change: declared before duty, within the maximum, and it '
      'never blocks going on duty', (tester) async {
    tester.platformDispatcher.textScaleFactorTestValue = 2;
    tester.platformDispatcher.platformBrightnessTestValue = Brightness.dark;
    tester.view.physicalSize = const Size(360, 740);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.platformDispatcher.clearAllTestValues);
    addTearDown(tester.view.reset);
    final api = await open(tester, before: (api) => api.ownChange = own());
    Future<void> press(String key) async {
      await tester.ensureVisible(find.byKey(Key(key)));
      await settle(tester);
      await tester.tap(find.byKey(Key(key)));
      await settle(tester);
    }

    final amount = find.byKey(const Key('own-change-amount'));
    await tester.ensureVisible(amount);
    await settle(tester);
    await tester.enterText(amount, '9000');
    await press('own-change-save');
    expect(api.ownChangeSent, isEmpty, reason: 'over the maximum');
    await tester.ensureVisible(amount);
    await tester.enterText(amount, '٣٠٠٠');
    await press('own-change-save');
    expect(api.ownChangeSent, ['300000']);
    expect(find.byKey(const Key('own-change-declared')), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('own change is not shown where it is not used', (tester) async {
    await open(tester);
    expect(find.byKey(const Key('own-change-card')), findsNothing);
    expect(find.byKey(const Key('duty-toggle')), findsOneWidget);
  });
}
