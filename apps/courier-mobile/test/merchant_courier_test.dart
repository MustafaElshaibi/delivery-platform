import 'package:dp_courier/core/l10n/app_strings.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/courier_api.dart';

/// T-DELIVERY-011: store nominations and the store leg in the courier app.
void main() {
  /// Nominations opened from the work screen (the entry needs one waiting).
  Future<CourierApi> openNominations(
    WidgetTester tester, {
    Locale locale = const Locale('ar'),
    void Function(CourierApi api)? before,
  }) async {
    final (_, api, _) = await launch(tester, locale: locale, before: before);
    await tapKey(tester, 'open-nominations');
    return api;
  }

  group('nominations', () {
    testWidgets('Arabic, right to left: only declining, and why', (
      tester,
    ) async {
      final s = ar.nominations;
      final api = await openNominations(
        tester,
        before: (api) => api.nominations.add(CourierApi.nomination('n1')),
      );

      expect(
        Directionality.of(tester.element(find.text(s.intro))),
        TextDirection.rtl,
      );
      expect(find.text('Crater Grill'), findsOneWidget);
      expect(find.text(s.allBranches), findsOneWidget);
      expect(find.text(s.vehicle(ar.vehicleMotorcycle)), findsOneWidget);
      expect(find.byKey(const Key('accept-n1')), findsNothing);

      await tapKey(tester, 'decline-n1');
      await tapKey(tester, 'confirm-decline');

      expect(api.nominationAnswers, ['decline n1']);
      expect(find.text(s.declined), findsOneWidget);
      expect(find.text(s.none), findsOneWidget);
    });

    testWidgets('English, left to right: declining asks first', (tester) async {
      final s = en.nominations;
      final api = await openNominations(
        tester,
        locale: const Locale('en'),
        before: (api) => api.nominations.add(
          CourierApi.nomination('n1', branches: ['Crater', 'Mansoura']),
        ),
      );

      expect(
        Directionality.of(tester.element(find.text(s.intro))),
        TextDirection.ltr,
      );
      expect(s.intro, contains('You cannot accept it'));
      expect(find.text('Branches: Crater · Mansoura'), findsOneWidget);

      await tapKey(tester, 'decline-n1');
      expect(find.text(s.declineTitle), findsOneWidget);
      await tapText(tester, s.keep);

      expect(api.nominationAnswers, isEmpty);
      expect(find.byKey(const Key('nomination-n1')), findsOneWidget);
    });

    testWidgets('the entry goes once nothing is waiting', (tester) async {
      await openNominations(
        tester,
        before: (api) => api.nominations.add(CourierApi.nomination('n1')),
      );
      await tapKey(tester, 'decline-n1');
      await tapKey(tester, 'confirm-decline');

      await tester.tap(find.byType(BackButton));
      await settle(tester);

      expect(find.byKey(const Key('duty-toggle')), findsOneWidget);
      expect(find.byKey(const Key('open-nominations')), findsNothing);
    });

    testWidgets('no entry without a nomination', (tester) async {
      await launch(tester);

      expect(find.byKey(const Key('duty-toggle')), findsOneWidget);
      expect(find.byKey(const Key('open-nominations')), findsNothing);
    });

    testWidgets('a failed request shows no entry and blocks nothing', (
      tester,
    ) async {
      await launch(
        tester,
        before: (api) => api
          ..nominationListRefusal = 'INTERNAL_ERROR'
          ..nominations.add(CourierApi.nomination('n1')),
      );

      expect(find.byKey(const Key('duty-toggle')), findsOneWidget);
      expect(find.byKey(const Key('open-nominations')), findsNothing);
    });

    testWidgets('a refused answer is shown; a failed reload offers a retry', (
      tester,
    ) async {
      final api = await openNominations(
        tester,
        before: (api) => api.nominations.add(CourierApi.nomination('n1')),
      );
      api
        ..nominationRefusal = 'NOMINATION_STATE_CONFLICT'
        ..nominationListRefusal = 'INTERNAL_ERROR';

      await tapKey(tester, 'decline-n1');
      await tapKey(tester, 'confirm-decline');

      expect(
        find.text(ar.forCode('NOMINATION_STATE_CONFLICT')!),
        findsOneWidget,
      );
      expect(find.byKey(const Key('nomination-notice')), findsNothing);

      api.nominationListRefusal = null;
      await tapText(tester, ar.retry);

      expect(find.byKey(const Key('nomination-n1')), findsOneWidget);
    });
  });

  group('store leg', () {
    void storeCourier(CourierApi api) => api
      ..kind = 'MERCHANT'
      ..employerName = 'Crater Grill'
      ..leg = 'STORE'
      ..availability = 'AVAILABLE';

    for (final strings in [ar, en]) {
      final code = strings.locale.languageCode;
      testWidgets('the offer names the employer and shows no pay ($code)', (
        tester,
      ) async {
        await launch(
          tester,
          locale: strings.locale,
          before: (api) {
            storeCourier(api);
            api.offering = true;
          },
        );
        final s = strings.nominations;

        expect(find.text(s.paidBy('Crater Grill')), findsOneWidget);
        expect(find.text(s.handCashTo('Crater Grill')), findsOneWidget);
        expect(find.byKey(const Key('offer-pay')), findsNothing);
        // The platform shows no amount for the pay.
        expect(find.textContaining('${strings.job.yourPay}:'), findsNothing);
      });
    }

    testWidgets('the delivery and the cash sheet say who gets the cash', (
      tester,
    ) async {
      await launch(
        tester,
        before: (api) {
          storeCourier(api);
          api
            ..deliveryStatus = 'EN_ROUTE'
            ..orderStatus = 'READY';
        },
      );
      final s = ar.nominations;

      expect(find.byKey(const Key('delivery-hand-cash')), findsOneWidget);
      expect(find.text(s.paidBy('Crater Grill')), findsOneWidget);
      expect(find.byKey(const Key('delivery-pay')), findsNothing);

      await tapKey(tester, 'delivery-next');

      expect(find.byKey(const Key('sheet-hand-cash')), findsOneWidget);
    });

    testWidgets('a platform delivery keeps the pay and no hand-over line', (
      tester,
    ) async {
      await launch(
        tester,
        before: (api) => api
          ..availability = 'AVAILABLE'
          ..deliveryStatus = 'ASSIGNED',
      );

      expect(find.byKey(const Key('delivery-pay')), findsOneWidget);
      expect(find.byKey(const Key('delivery-hand-cash')), findsNothing);
    });

    testWidgets('earnings and statements say store deliveries are not there', (
      tester,
    ) async {
      await launch(tester, before: storeCourier);
      final note = ar.nominations.notCounted('Crater Grill');

      await tapKey(tester, 'open-earnings');
      expect(find.text(note), findsOneWidget);

      await tapKey(tester, 'open-statements');
      expect(find.text(note), findsOneWidget);
    });

    testWidgets('a platform courier sees no such note', (tester) async {
      await launch(tester);

      await tapKey(tester, 'open-earnings');

      expect(find.byKey(const Key('store-delivery-note')), findsNothing);
    });
  });

  test('both languages have every nomination error text', () {
    for (final code in [
      'NOMINATION_NOT_FOUND',
      'NOMINATION_STATE_CONFLICT',
      'NOMINATION_EXPIRED',
      'PHONE_NOT_VERIFIED',
    ]) {
      expect(AppStrings.forLocale(const Locale('ar')).forCode(code), isNotNull);
      expect(AppStrings.forLocale(const Locale('en')).forCode(code), isNotNull);
    }
  });
}
