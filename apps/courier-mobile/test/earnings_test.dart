import 'package:dp_courier/features/earnings/earnings_screen.dart';
import 'package:dp_mobile_core/formatting.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/courier_api.dart';

/// T-DELIVERY-010 (D-011): the courier sees the pay before accepting, on the delivery, and in
/// the earnings list.
void main() {
  final j = ar.job;

  Future<CourierApi> online(
    WidgetTester tester, {
    void Function(CourierApi api)? before,
  }) async {
    final (_, api, _) = await launch(
      tester,
      before: (api) {
        api.availability = 'AVAILABLE';
        before?.call(api);
      },
    );
    return api;
  }

  testWidgets(
    'the offer shows the pay before accepting; the delivery keeps it',
    (tester) async {
      final api = await online(tester, before: (api) => api.offering = true);
      expect(find.byKey(const Key('offer-pay')), findsOneWidget);
      expect(find.textContaining('600.00 YER'), findsOneWidget);
      expect(find.text(j.yourPay), findsOneWidget);

      await tapKey(tester, 'offer-accept');
      expect(api.keys['accept'], hasLength(1));
      expect(find.byKey(const Key('delivery-pay')), findsOneWidget);
      expect(
        tester.widget<Text>(find.byKey(const Key('delivery-pay'))).data,
        contains('600.00 YER'),
      );
      expect(find.text(j.yourPay), findsOneWidget);
    },
  );

  testWidgets('the offer lists only the extra pay rates that are set', (
    tester,
  ) async {
    await online(
      tester,
      before: (api) {
        api.offering = true;
        api.additions = {
          'waiting': {
            'perMinuteMinor': '1000',
            'graceMinutes': 10,
            'capMinor': '20000',
          },
          'failedDeliveryMinor': '5000',
          'returnTripMinor': null,
        };
      },
    );
    String yer(String minor) =>
        formatMoney(minor, exponent: 2, currency: 'YER');
    expect(find.text(j.extrasTitle), findsOneWidget);
    expect(
      find.text(
        '${j.extraWaiting(yer('1000'), 10)} (${j.extraCap(yer('20000'))})',
      ),
      findsOneWidget,
    );
    expect(find.text(j.extraFailed(yer('5000'))), findsOneWidget);
    expect(find.textContaining(j.extraReturn('')), findsNothing);
  });

  testWidgets('an offer with no extra rates says nothing about them', (
    tester,
  ) async {
    await online(tester, before: (api) => api.offering = true);
    expect(find.byKey(const Key('offer-card')), findsOneWidget);
    expect(find.byKey(const Key('offer-extras')), findsNothing);
  });

  testWidgets(
    'an offer without pay (made before payout rules) shows no pay line',
    (tester) async {
      await online(
        tester,
        before: (api) {
          api.offering = true;
          api.payoutMinor = null;
        },
      );
      expect(find.byKey(const Key('offer-card')), findsOneWidget);
      expect(find.byKey(const Key('offer-pay')), findsNothing);
    },
  );

  testWidgets(
    'earnings: today by default, then the last 7 days, from local midnight',
    (tester) async {
      final api = await online(
        tester,
        before: (api) => api.earned.addAll([
          {
            'deliveryId': 'de1de1de-0000-4000-8000-000000000002',
            'storeName': 'Aden Demo Kitchen',
            'deliveredAt': '2026-11-27T10:30:00.000Z',
            'payoutMinor': '60000',
          },
          {
            'deliveryId': 'de1de1de-0000-4000-8000-000000000003',
            'storeName': 'Crater Grocery',
            'deliveredAt': '2026-11-27T09:00:00.000Z',
            'payoutMinor': null,
          },
        ]),
      );
      await tapKey(tester, 'open-earnings');

      expect(find.text(j.earningsTitle), findsWidgets);
      expect(find.textContaining('600.00 YER'), findsWidgets);
      expect(find.text(j.deliveries(2)), findsOneWidget);
      expect(find.text('Crater Grocery'), findsOneWidget);
      expect(find.text(j.payNotSet), findsOneWidget);
      // Once for the work screen and again for the tab, both from local midnight.
      expect(api.earningsSince.toSet(), hasLength(1));
      final today = DateTime.parse(api.earningsSince.last).toLocal();
      final now = DateTime.now();
      expect(today, DateTime(now.year, now.month, now.day));

      await tester.tap(find.text(j.last7Days));
      await settle(tester);
      final week = DateTime.parse(api.earningsSince.last).toLocal();
      expect(week, DateTime(now.year, now.month, now.day - 6));
    },
  );

  testWidgets('no deliveries: an empty state, not an error', (tester) async {
    await online(tester);
    await tapKey(tester, 'open-earnings');
    expect(find.byKey(const Key('earnings-empty')), findsOneWidget);
    expect(find.textContaining('0.00 YER'), findsOneWidget);
  });

  test('period starts and Arabic counts', () {
    final now = DateTime(2026, 12, 2, 18, 45);
    expect(periodStart(EarningsPeriod.today, now), DateTime(2026, 12, 2));
    expect(periodStart(EarningsPeriod.last7Days, now), DateTime(2026, 11, 26));
    expect(j.deliveries(1), 'توصيلة واحدة');
    expect(j.deliveries(2), 'توصيلتان');
    expect(j.deliveries(5), '5 توصيلات');
    expect(j.deliveries(11), '11 توصيلة');
    expect(j.deliveries(103), '103 توصيلات');
    expect(en.job.deliveries(1), '1 delivery');
    expect(en.job.deliveries(3), '3 deliveries');
  });
}
