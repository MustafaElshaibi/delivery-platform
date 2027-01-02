import 'package:dp_courier/features/work/duty_controller.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/courier_api.dart';

/// T-MOBILE-007: on duty in the background. The keep-alive (a foreground service on Android) runs
/// while online, so sharing and offer checks continue with the app hidden, and a new offer rings.
void main() {
  final j = ar.job;

  Future<void> hide(WidgetTester tester) async {
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    await settle(tester);
  }

  testWidgets(
    'going online asks for notifications and starts the on-duty keep-alive; offline stops it',
    (tester) async {
      await launch(tester);

      await tapText(tester, ar.goOnline);

      expect(alerts.permissionRequests, 1);
      expect(keepAlive.log, ['keep-alive start']);
      expect(keepAlive.active, isTrue);
      expect(keepAlive.title, j.onDutyTitle);

      await tapText(tester, ar.goOffline);

      expect(keepAlive.log, ['keep-alive start', 'keep-alive stop']);
      expect(keepAlive.active, isFalse);
    },
  );

  testWidgets('a courier already online when the app opens is kept alive', (
    tester,
  ) async {
    await launch(tester, before: (api) => api.availability = 'AVAILABLE');

    expect(keepAlive.active, isTrue);
  });

  testWidgets('already online when the app opens: the position goes at once', (
    tester,
  ) async {
    final (_, api, _) = await launch(
      tester,
      before: (api) => api.availability = 'AVAILABLE',
    );

    expect(api.locationPosts, 1);
    expect(find.textContaining(ar.locationShared), findsOneWidget);
    expect(find.text(ar.locationNotYet), findsNothing);
  });

  testWidgets(
    'a refresh keeps the time of the last position and sends a new one',
    (tester) async {
      final (_, api, _) = await launch(tester);
      await tapText(tester, ar.goOnline);
      expect(api.locationPosts, 1);

      final app = tester.element(find.byType(Scaffold).first);
      final duty = ProviderScope.containerOf(app).read(dutyProvider.notifier);
      final seen = <DateTime?>[];
      final sub = ProviderScope.containerOf(app)
          .listen(dutyProvider, (_, next) => seen.add(next.value?.lastSentAt));
      addTearDown(sub.close);
      await tester.runAsync(duty.reload);
      await settle(tester);

      expect(api.locationPosts, 2);
      expect(seen, isNotEmpty);
      expect(seen, everyElement(isNotNull));
      expect(find.text(ar.locationNotYet), findsNothing);
    },
  );

  testWidgets('on duty in the background, positions keep going', (
    tester,
  ) async {
    final (_, api, _) = await launch(tester);
    await tapText(tester, ar.goOnline);
    final before = api.locationPosts;

    await hide(tester);
    await nextTick(tester);
    await nextTick(tester);

    expect(api.locationPosts, before + 2);
  });

  testWidgets(
    'in the background a new offer rings with the store and the cash; accepting clears it',
    (tester) async {
      final (_, api, _) = await launch(
        tester,
        before: (api) => api.availability = 'AVAILABLE',
        jobPoll: const Duration(seconds: 5),
      );
      await hide(tester);

      api.offering = true;
      await tester.pump(const Duration(seconds: 5));
      await settle(tester);

      expect(alerts.shown, hasLength(1));
      expect(alerts.shown.single, contains('Aden Demo Kitchen'));
      expect(alerts.shown.single, contains('1,700.00 YER'));
      expect(alerts.shown.single, startsWith(j.offerAlertTitle));

      // The same offer on the next check does not ring again.
      await tester.pump(const Duration(seconds: 5));
      await settle(tester);
      expect(alerts.shown, hasLength(1));

      // Back in front (the courier tapped the notification) and accept.
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await settle(tester);
      await tapKey(tester, 'offer-accept');

      expect(alerts.cleared, 1);
      expect(find.byKey(const Key('delivery-card')), findsOneWidget);
    },
  );

  testWidgets('an offer that expires unanswered clears its alert', (
    tester,
  ) async {
    final (_, api, _) = await launch(
      tester,
      before: (api) => api
        ..availability = 'AVAILABLE'
        ..offering = true,
    );
    expect(alerts.shown, hasLength(1));

    api.offering = false;
    await pollJobs(tester);

    expect(alerts.cleared, 1);
  });

  testWidgets('a new offer paid online rings without a cash amount', (
    tester,
  ) async {
    final (_, api, _) = await launch(
      tester,
      before: (api) => api
        ..availability = 'AVAILABLE'
        ..paymentMethod = 'ONLINE'
        ..cashMinor = '0',
      jobPoll: const Duration(seconds: 5),
    );
    await hide(tester);
    api.offering = true;
    await tester.pump(const Duration(seconds: 5));
    await settle(tester);

    expect(
      alerts.shown.single,
      contains(j.offerAlertPaid('Aden Demo Kitchen')),
    );
  });

  testWidgets('signing out stops the keep-alive', (tester) async {
    await launch(tester, before: (api) => api.availability = 'AVAILABLE');
    expect(keepAlive.active, isTrue);

    await signOut(tester);

    expect(keepAlive.active, isFalse);
  });

  testWidgets('when the server says off duty, the keep-alive stops', (
    tester,
  ) async {
    final (_, api, _) = await launch(tester);
    await tapText(tester, ar.goOnline);

    api.availability = 'OFFLINE'; // Operations took the courier offline.
    await nextTick(tester);

    expect(find.text(ar.offline), findsOneWidget);
    expect(keepAlive.active, isFalse);
  });

  testWidgets('notifications refused: still online, with a hint', (
    tester,
  ) async {
    await launch(tester, device: (_, alerts) => alerts.allow = false);

    await tapText(tester, ar.goOnline);

    expect(find.text(ar.online), findsOneWidget);
    expect(find.byKey(const Key('notifications-off')), findsOneWidget);
  });
}
