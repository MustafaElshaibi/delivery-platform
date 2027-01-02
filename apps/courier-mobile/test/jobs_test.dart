import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/courier_api.dart';

/// T-MOBILE-006: offers and the delivery flow on a scripted courier API that applies the server
/// rules (expectedStatus, ORDER_NOT_READY, CONTACT_ATTEMPTS_REQUIRED, release before pickup).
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

  Future<CourierApi> assigned(
    WidgetTester tester, {
    String status = 'ASSIGNED',
    String orderStatus = 'PREPARING',
  }) => online(
    tester,
    before: (api) {
      api.deliveryStatus = status;
      api.orderStatus = orderStatus;
    },
  );

  group('offers', () {
    testWidgets('online and free: waiting, then an offer appears on a poll', (
      tester,
    ) async {
      final api = await online(tester);
      expect(find.text(j.waitingForOffers), findsOneWidget);

      api.offering = true;
      await pollJobs(tester);

      expect(find.byKey(const Key('offer-card')), findsOneWidget);
      expect(find.text('Aden Demo Kitchen'), findsOneWidget);
      expect(find.text('${j.toStore}: ${j.km('0.5')}'), findsOneWidget);
      expect(find.text('${j.trip}: ${j.km('2.3')}'), findsOneWidget);
      expect(find.text(j.straightLine), findsOneWidget);
      expect(find.textContaining('1,700.00 YER'), findsOneWidget);
      expect(find.text(j.secondsLeft(40)), findsOneWidget);
      // Nothing about the customer before acceptance (D-023).
      expect(find.textContaining('Fatima'), findsNothing);
      expect(find.textContaining('blue door'), findsNothing);
    });

    for (final (method, paid) in [
      ('ONLINE', true),
      ('CASH', false),
      (null, false),
    ]) {
      testWidgets('an offer with no cash, paid by ${method ?? 'not said'}', (
        tester,
      ) async {
        final api = await online(tester);
        api.paymentMethod = method;
        api.cashMinor = '0';
        api.offering = true;
        await pollJobs(tester);

        expect(find.text(j.paidOnline), paid ? findsOneWidget : findsNothing);
        expect(
          find.text(j.cashToCollect),
          paid ? findsNothing : findsOneWidget,
        );
      });
    }

    testWidgets('offline: no offer is asked for', (tester) async {
      final (_, api, _) = await launch(tester);
      expect(api.jobLog, ['GET delivery']);
      expect(find.text(j.waitingForOffers), findsNothing);
    });

    testWidgets('accept shows the delivery with the customer and handover', (
      tester,
    ) async {
      final api = await online(tester, before: (api) => api.offering = true);

      await tapKey(tester, 'offer-accept');

      expect(api.keys['accept'], hasLength(1));
      expect(find.byKey(const Key('delivery-card')), findsOneWidget);
      expect(find.byKey(const Key('delivery-position-shared')), findsOneWidget);
      expect(find.text(j.statusAssigned), findsOneWidget);
      expect(find.text('Fatima'), findsOneWidget);
      expect(
        find.text('Crater, near the old market, blue door'),
        findsOneWidget,
      );
      expect(
        find.text('${j.notesForCourier}: Call on arrival'),
        findsOneWidget,
      );
      expect(find.text('2 × Zurbian'), findsOneWidget);
      expect(find.text(j.arrived), findsOneWidget);
    });

    testWidgets('an offer someone else took says so and goes back to waiting', (
      tester,
    ) async {
      final api = await online(
        tester,
        before: (api) => api
          ..offering = true
          ..offerGone = true,
      );

      await tapKey(tester, 'offer-accept');

      expect(find.text(j.offerGone), findsOneWidget);
      expect(find.byKey(const Key('offer-card')), findsNothing);
      expect(find.text(j.waitingForOffers), findsOneWidget);
      expect(api.deliveryStatus, isNull);
    });

    testWidgets('decline goes back to waiting', (tester) async {
      final api = await online(tester, before: (api) => api.offering = true);

      await tapKey(tester, 'offer-decline');

      expect(api.jobLog, contains('decline'));
      expect(find.byKey(const Key('offer-card')), findsNothing);
      expect(find.text(j.waitingForOffers), findsOneWidget);
    });

    testWidgets('an offer with no time left cannot be accepted', (
      tester,
    ) async {
      await online(
        tester,
        before: (api) => api
          ..offering = true
          ..offerSecondsLeft = 0,
      );

      final accept = tester.widget<FilledButton>(
        find.byKey(const Key('offer-accept')),
      );
      expect(accept.onPressed, isNull);
    });
  });

  group('delivery flow', () {
    testWidgets(
      'an order paid online: nothing to collect, no cash to type or to dispute',
      (tester) async {
        final api = await online(
          tester,
          before: (api) {
            api.deliveryStatus = 'EN_ROUTE';
            api.orderStatus = 'PICKED_UP';
            api.paymentMethod = 'ONLINE';
            api.cashMinor = '0';
          },
        );
        expect(find.text(j.paidOnline), findsOneWidget);
        expect(find.text(j.nothingToCollect), findsOneWidget);
        expect(find.text(j.cashToCollect), findsNothing);
        expect(find.text('0.00 YER'), findsNothing);

        await tapKey(tester, 'delivery-next');
        expect(find.text(j.cashTitle), findsNothing);
        expect(find.byKey(const Key('cash-kept')), findsNothing);
        expect(find.byKey(const Key('report-dispute')), findsNothing);

        await tapKey(tester, 'confirm-delivered');
        expect(api.bodies['delivered'], {
          'expectedStatus': 'EN_ROUTE',
          'collectedMinor': '0',
        });
        expect(find.text(j.deliveryDone), findsOneWidget);
      },
    );

    testWidgets(
      'arrive, wait for the store, pick up, depart, deliver with the exact cash',
      (tester) async {
        final api = await assigned(tester);

        await tapKey(tester, 'delivery-next');
        expect(api.bodies['arrived'], {'expectedStatus': 'ASSIGNED'});
        expect(find.text(j.statusAtStore), findsOneWidget);
        expect(find.text(j.waitingForReady), findsOneWidget);
        expect(
          tester
              .widget<FilledButton>(find.byKey(const Key('delivery-next')))
              .onPressed,
          isNull,
        );

        api.orderStatus = 'READY';
        await pollJobs(tester);
        expect(find.text(j.waitingForReady), findsNothing);

        await tapKey(tester, 'delivery-next');
        expect(api.bodies['picked-up'], {'expectedStatus': 'AT_STORE'});
        expect(find.text(j.statusPickedUp), findsOneWidget);
        // After pickup the courier cannot give it back, only report a problem.
        expect(find.text(j.reportProblem), findsOneWidget);

        await tapKey(tester, 'delivery-next');
        expect(find.text(j.statusEnRoute), findsOneWidget);

        await tapKey(tester, 'delivery-next');
        expect(find.text(j.cashTitle), findsOneWidget);
        expect(
          tester
              .widget<TextField>(find.byKey(const Key('cash-kept')))
              .controller!
              .text,
          '1700.00',
        );
        await tapKey(tester, 'confirm-delivered');

        expect(api.bodies['delivered'], {
          'expectedStatus': 'EN_ROUTE',
          'collectedMinor': '170000',
        });
        expect(find.text(j.deliveryDone), findsOneWidget);
        expect(find.byKey(const Key('delivery-card')), findsNothing);
        expect(find.text(j.waitingForOffers), findsOneWidget);
        // One key per step, each different.
        final all = [
          for (final a in ['arrived', 'picked-up', 'departed', 'delivered'])
            ...api.keys[a]!,
        ];
        expect(all.toSet(), hasLength(4));
      },
    );

    testWidgets('a different amount in Arabic digits, disputed, is recorded', (
      tester,
    ) async {
      final api = await assigned(tester, status: 'EN_ROUTE');

      await tapKey(tester, 'delivery-next');
      await tester.enterText(find.byKey(const Key('cash-kept')), '١٬٥٠٠');
      await tester.pump();
      expect(find.text(j.amountDiffers), findsOneWidget);
      await tapKey(tester, 'report-dispute');
      expect(find.text(j.disputeTitle), findsOneWidget);
      await tapKey(tester, 'confirm-dispute');

      expect(api.bodies['delivered'], {
        'expectedStatus': 'EN_ROUTE',
        'collectedMinor': '150000',
        'disputed': true,
      });
    });

    testWidgets(
      'a dispute needs a second confirmation; cancelling sends nothing',
      (tester) async {
        final api = await assigned(tester, status: 'EN_ROUTE');

        await tapKey(tester, 'delivery-next');
        await tapKey(tester, 'report-dispute');
        expect(find.text(j.disputeTitle), findsOneWidget);
        await tester.tap(find.text(j.cancel));
        await settle(tester);

        expect(api.bodies['delivered'], isNull);
        expect(api.deliveryStatus, 'EN_ROUTE');
        expect(find.text(j.cashTitle), findsOneWidget);
      },
    );

    Future<CourierApi> withPin(
      WidgetTester tester, {
      String state = 'ACTIVE',
      int left = 5,
    }) => online(
      tester,
      before: (api) => api
        ..deliveryStatus = 'EN_ROUTE'
        ..pinRequired = true
        ..handoverState = state
        ..pinAttemptsLeft = left,
    );

    FilledButton confirmButton(WidgetTester tester) =>
        tester.widget<FilledButton>(find.byKey(const Key('confirm-delivered')));

    testWidgets(
      'a delivery that needs a PIN sends the code typed in Arabic digits',
      (tester) async {
        final api = await withPin(tester);

        await tapKey(tester, 'delivery-next');
        expect(find.text(j.pinHelp), findsOneWidget);
        expect(find.text(j.pinAttemptsLeft(5)), findsOneWidget);
        // No code yet: nothing can be sent.
        expect(confirmButton(tester).onPressed, isNull);

        await tester.enterText(find.byKey(const Key('delivery-pin')), '٠٤٢٧١');
        await tester.pump();
        expect(find.text(j.pinInvalid), findsOneWidget);
        expect(confirmButton(tester).onPressed, isNull);

        await tester.enterText(find.byKey(const Key('delivery-pin')), '٠٤٢٧١٦');
        await tester.pump();
        await tapKey(tester, 'confirm-delivered');
        // Wrong: the server's reason is shown and the sheet stays open.
        expect(find.text(j.forCode('PIN_INCORRECT')!), findsOneWidget);
        expect(api.deliveryStatus, 'EN_ROUTE');
        // The refused code reloaded the delivery: the sheet shows one attempt fewer.
        expect(find.text(j.pinAttemptsLeft(4)), findsOneWidget);

        await tester.enterText(find.byKey(const Key('delivery-pin')), '٠٤٢٧١٥');
        await tester.pump();
        await tapKey(tester, 'confirm-delivered');
        expect(api.bodies['delivered'], {
          'expectedStatus': 'EN_ROUTE',
          'collectedMinor': '170000',
          'pin': '042715',
        });
        expect(api.deliveryStatus, isNull);
        // A refused request is never retried with the same key, so the corrected code (a
        // different body) is not mistaken for a replay.
        expect(api.keys['delivered']!.toSet(), hasLength(2));
      },
    );

    testWidgets('the last wrong code locks it, and the sheet says so at once', (
      tester,
    ) async {
      final api = await withPin(tester, left: 1);
      await tapKey(tester, 'delivery-next');
      await tester.enterText(find.byKey(const Key('delivery-pin')), '111111');
      await tester.pump();
      await tapKey(tester, 'confirm-delivered');
      expect(api.handoverState, 'LOCKED');
      expect(find.byKey(const Key('pin-locked')), findsOneWidget);
      expect(find.byKey(const Key('delivery-pin')), findsNothing);
      expect(confirmButton(tester).onPressed, isNull);
    });

    testWidgets('a locked code cannot be tried (support only)', (tester) async {
      final api = await withPin(tester, state: 'LOCKED', left: 0);
      await tapKey(tester, 'delivery-next');
      expect(find.byKey(const Key('pin-locked')), findsOneWidget);
      expect(find.byKey(const Key('delivery-pin')), findsNothing);
      expect(confirmButton(tester).onPressed, isNull);
      expect(api.bodies['delivered'], isNull);
    });

    testWidgets('after support confirmed the handover no code is asked', (
      tester,
    ) async {
      final api = await withPin(tester, state: 'CONFIRMED');
      await tapKey(tester, 'delivery-next');
      expect(find.byKey(const Key('pin-by-support')), findsOneWidget);
      await tapKey(tester, 'confirm-delivered');
      expect(api.bodies['delivered'], {
        'expectedStatus': 'EN_ROUTE',
        'collectedMinor': '170000',
      });
    });

    testWidgets('an invalid amount cannot be sent', (tester) async {
      final api = await assigned(tester, status: 'EN_ROUTE');

      await tapKey(tester, 'delivery-next');
      await tester.enterText(find.byKey(const Key('cash-kept')), '17.005');
      await tester.pump();

      expect(find.text(j.amountInvalid), findsOneWidget);
      expect(
        tester
            .widget<FilledButton>(find.byKey(const Key('confirm-delivered')))
            .onPressed,
        isNull,
      );
      expect(api.bodies['delivered'], isNull);
    });

    testWidgets(
      'a delivery that moved on is shown as it is now, not advanced',
      (tester) async {
        final api = await assigned(tester);
        // Support moved it while the screen still says ASSIGNED.
        api.deliveryStatus = 'AT_STORE';

        await tapKey(tester, 'delivery-next');

        expect(api.jobLog.where((e) => e == 'arrived'), hasLength(1));
        expect(api.deliveryStatus, 'AT_STORE');
        expect(find.text(j.deliveryChanged), findsOneWidget);
        expect(find.text(j.statusAtStore), findsOneWidget);
      },
    );

    testWidgets(
      'a lost answer: the next tap checks the delivery first and does not repeat the step',
      (tester) async {
        final api = await assigned(tester);
        api.dropNextAnswer = true;

        await tapKey(tester, 'delivery-next');
        // Applied on the server, but the app never heard back.
        expect(api.deliveryStatus, 'AT_STORE');
        expect(find.text(ar.errOffline), findsOneWidget);
        expect(find.text(j.statusAssigned), findsOneWidget);

        await tapKey(tester, 'delivery-next');

        expect(api.jobLog.where((e) => e == 'arrived'), hasLength(1));
        expect(find.text(j.deliveryChanged), findsOneWidget);
        expect(find.text(j.statusAtStore), findsOneWidget);
      },
    );

    testWidgets(
      'no connection: the retry, after checking the delivery, reuses the same key',
      (tester) async {
        final api = await assigned(tester);
        api.offlineNext = true;

        await tapKey(tester, 'delivery-next');
        expect(api.deliveryStatus, 'ASSIGNED');
        expect(find.text(ar.errOffline), findsOneWidget);

        await tapKey(tester, 'delivery-next');

        expect(api.keys['arrived'], hasLength(2));
        expect(api.keys['arrived']![0], api.keys['arrived']![1]);
        expect(find.text(j.statusAtStore), findsOneWidget);
        final arrivedAt = api.jobLog.lastIndexOf('arrived');
        expect(api.jobLog[arrivedAt - 1], 'GET delivery');
      },
    );

    testWidgets('unreachable customer needs two contact attempts', (
      tester,
    ) async {
      final api = await assigned(tester, status: 'EN_ROUTE');

      await tapKey(tester, 'delivery-secondary');
      await tapKey(tester, 'cause-CUSTOMER_UNREACHABLE');
      await tapKey(tester, 'attempts-more');
      await tapKey(tester, 'send-problem');

      expect(
        find.text(j.forCode('CONTACT_ATTEMPTS_REQUIRED')!),
        findsOneWidget,
      );
      expect(api.deliveryStatus, 'EN_ROUTE');

      await tapKey(tester, 'attempts-more');
      await tester.enterText(
        find.byKey(const Key('problem-note')),
        'No answer',
      );
      await tapKey(tester, 'send-problem');

      expect(api.bodies['failed'], {
        'expectedStatus': 'EN_ROUTE',
        'cause': 'CUSTOMER_UNREACHABLE',
        'contactAttempts': 2,
        'note': 'No answer',
      });
      expect(find.text(j.failureReported), findsOneWidget);
      expect(find.byKey(const Key('delivery-card')), findsNothing);
    });

    testWidgets('give the delivery back before pickup, with a reason', (
      tester,
    ) async {
      final api = await assigned(tester, status: 'AT_STORE');

      await tapKey(tester, 'delivery-secondary');
      await tester.enterText(
        find.byKey(const Key('release-reason')),
        'Vehicle problem',
      );
      await tester.pump();
      await tapKey(tester, 'confirm-release');

      expect(api.bodies['release'], {
        'expectedStatus': 'AT_STORE',
        'reason': 'Vehicle problem',
      });
      expect(find.text(j.released), findsOneWidget);
      expect(find.byKey(const Key('delivery-card')), findsNothing);
    });

    testWidgets('call opens the dialler with the customer number', (
      tester,
    ) async {
      final api = await assigned(tester);

      await tapKey(tester, 'call-customer');

      expect(api.opened.single, Uri.parse('tel:+967771111111'));
    });

    testWidgets('after a restart the active delivery comes back first', (
      tester,
    ) async {
      final api = await assigned(tester, status: 'PICKED_UP');

      expect(api.jobLog.first, 'GET delivery');
      expect(api.jobLog, isNot(contains('GET offer')));
      expect(find.text(j.statusPickedUp), findsOneWidget);
    });
  });
}
