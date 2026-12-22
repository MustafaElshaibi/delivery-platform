import 'package:dp_courier/core/l10n/app_strings.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/courier_api.dart';

/// T-DELIVERY-011: store nominations and the store leg in the courier app.
void main() {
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
    testWidgets(
      'Arabic, right to left: accepting says Operations must approve',
      (tester) async {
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

        await tapKey(tester, 'accept-n1');

        expect(api.nominationAnswers, ['accept n1']);
        expect(find.text(s.accepted('Crater Grill')), findsOneWidget);
        expect(find.text(s.none), findsOneWidget);
      },
    );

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
      expect(find.text('Branches: Crater · Mansoura'), findsOneWidget);

      await tapKey(tester, 'decline-n1');
      expect(find.text(s.declineTitle), findsOneWidget);
      await tapText(tester, s.keep);
      expect(api.nominationAnswers, isEmpty);

      await tapKey(tester, 'decline-n1');
      await tapKey(tester, 'confirm-decline');

      expect(api.nominationAnswers, ['decline n1']);
      expect(find.text('You declined the nomination.'), findsOneWidget);
      expect(find.byKey(const Key('nominations-empty')), findsOneWidget);
    });

    testWidgets('empty', (tester) async {
      await openNominations(tester);
      expect(find.text(ar.nominations.none), findsOneWidget);
    });

    testWidgets('a failed load offers a retry', (tester) async {
      final api = await openNominations(
        tester,
        before: (api) => api
          ..nominationListRefusal = 'INTERNAL_ERROR'
          ..nominations.add(CourierApi.nomination('n1')),
      );
      expect(find.text(ar.retry), findsOneWidget);
      expect(find.byKey(const Key('nomination-n1')), findsNothing);

      api.nominationListRefusal = null;
      await tapText(tester, ar.retry);

      expect(find.byKey(const Key('nomination-n1')), findsOneWidget);
    });

    testWidgets('a refused answer is shown and the list stays', (tester) async {
      await openNominations(
        tester,
        before: (api) => api
          ..nominationRefusal = 'COURIER_APPLICATION_EXISTS'
          ..nominations.add(CourierApi.nomination('n1')),
      );

      await tapKey(tester, 'accept-n1');

      expect(
        find.text(ar.forCode('COURIER_APPLICATION_EXISTS')!),
        findsOneWidget,
      );
      expect(find.byKey(const Key('nomination-n1')), findsOneWidget);
      expect(find.byKey(const Key('nomination-notice')), findsNothing);
    });

    testWidgets('reachable without a courier profile', (tester) async {
      final (_, api, _) = await launch(
        tester,
        before: (api) => api
          ..meRefusal = 'FORBIDDEN'
          ..nominations.add(CourierApi.nomination('n1')),
      );

      await tapKey(tester, 'splash-nominations');

      expect(find.byKey(const Key('nomination-n1')), findsOneWidget);
      await tapKey(tester, 'accept-n1');
      expect(api.nominationAnswers, ['accept n1']);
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
      'COURIER_APPLICATION_EXISTS',
      'MERCHANT_NOT_ACTIVE',
      'PHONE_NOT_VERIFIED',
    ]) {
      expect(AppStrings.forLocale(const Locale('ar')).forCode(code), isNotNull);
      expect(AppStrings.forLocale(const Locale('en')).forCode(code), isNotNull);
    }
  });
}
