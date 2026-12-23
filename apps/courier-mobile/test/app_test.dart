import 'package:dp_courier/core/location/location_source.dart';
import 'package:dp_courier/features/authentication/presentation/sign_in_screen.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/courier_api.dart';

/// T-MOBILE-005: courier sign-in, account status and availability with position sharing.
void main() {
  testWidgets(
    'signs out on the Arabic, right-to-left courier sign-in with no registration',
    (tester) async {
      await launch(tester, signedIn: false);

      expect(find.text(ar.signInTitle), findsOneWidget);
      expect(find.text(ar.signInIntro), findsOneWidget);
      expect(
        Directionality.of(tester.element(find.byType(SignInScreen))),
        TextDirection.rtl,
      );
    },
  );

  testWidgets('an account that is not an approved courier is told so', (
    tester,
  ) async {
    final (backend, _, _) = await launch(
      tester,
      signedIn: false,
      before: (api) => api.loginRefusal = 'CLIENT_NOT_ALLOWED',
    );

    await tester.enterText(find.byKey(const Key('phone')), '771234567');
    await tester.enterText(find.byKey(const Key('password')), 'secret-pass-1');
    await tapText(tester, ar.signIn);

    expect(find.text(ar.forCode('CLIENT_NOT_ALLOWED')!), findsOneWidget);
    final login = backend.requests.firstWhere(
      (r) => r.path == '/api/v1/auth/login',
    );
    expect(
      (login.data as String).contains('"clientType":"COURIER_APP"'),
      isTrue,
    );
  });

  testWidgets(
    'signs in to the work screen, offline, with name, status and vehicle',
    (tester) async {
      await launch(tester, signedIn: false);

      await tester.enterText(find.byKey(const Key('phone')), '771234567');
      await tester.enterText(
        find.byKey(const Key('password')),
        'secret-pass-1',
      );
      await tapText(tester, ar.signIn);

      expect(find.text(ar.welcome('Saleh')), findsOneWidget);
      expect(
        find.text('${ar.statusApproved} · ${ar.vehicleMotorcycle}'),
        findsOneWidget,
      );
      expect(find.text(ar.offline), findsOneWidget);
      expect(find.text(ar.goOnline), findsOneWidget);
    },
  );

  testWidgets(
    'going online reads the location first, then sets AVAILABLE, then sends it',
    (tester) async {
      final (_, api, _) = await launch(tester);

      await tapText(tester, ar.goOnline);

      expect(api.log, ['GET me', 'location', 'PUT true', 'POST location']);
      expect(find.text(ar.online), findsOneWidget);
      expect(find.textContaining(ar.locationShared), findsOneWidget);
      expect(find.text(ar.keepAppOpen), findsOneWidget);
      final sent = api.positions.single;
      expect([sent['lat'], sent['lng']], [12.7797, 45.0367]);
      expect(DateTime.parse(sent['recordedAt']! as String).isUtc, isTrue);
    },
  );

  testWidgets(
    'while online a position goes every interval; going offline stops it',
    (tester) async {
      final (_, api, _) = await launch(tester);
      await tapText(tester, ar.goOnline);
      expect(api.locationPosts, 1);

      await nextTick(tester);
      await nextTick(tester);
      expect(api.locationPosts, 3);

      await tapText(tester, ar.goOffline);
      expect(api.log.last, 'PUT false');
      expect(find.text(ar.offline), findsOneWidget);

      await nextTick(tester);
      await nextTick(tester);
      expect(api.locationPosts, 3, reason: 'no positions after going offline');
    },
  );

  testWidgets('without location permission the courier stays offline', (
    tester,
  ) async {
    final (_, api, location) = await launch(tester);
    location.problem = LocationProblem.denied;

    await tapText(tester, ar.goOnline);

    expect(find.text(ar.locDenied), findsOneWidget);
    expect(find.text(ar.offline), findsOneWidget);
    expect(
      api.log.where((e) => e.startsWith('PUT')),
      isEmpty,
      reason: 'never online without a fix',
    );
  });

  testWidgets(
    'without the on-duty keep-alive, leaving the app stops sharing; coming back reloads and sends',
    (tester) async {
      final (_, api, _) = await launch(
        tester,
        device: (keepAlive, _) => keepAlive.failStart = true,
      );
      await tapText(tester, ar.goOnline);

      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
      await settle(tester);
      final before = api.locationPosts;
      await nextTick(tester);
      await nextTick(tester);
      expect(
        api.locationPosts,
        before,
        reason: 'no sharing in the background (T-MOBILE-007)',
      );

      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await settle(tester);

      expect(api.log.sublist(api.log.length - 3), [
        'GET me',
        'location',
        'POST location',
      ]);
      await nextTick(tester);
      expect(api.locationPosts, before + 2, reason: 'the timer runs again');
    },
  );

  testWidgets(
    'when the server no longer sees the courier on duty, the app shows offline',
    (tester) async {
      final (_, api, _) = await launch(tester);
      await tapText(tester, ar.goOnline);

      api.availability =
          'OFFLINE'; // Operations, or a suspension, took the courier offline.
      await nextTick(tester);

      expect(find.text(ar.offline), findsOneWidget);
      final posts = api.locationPosts;
      await nextTick(tester);
      expect(api.locationPosts, posts, reason: 'the timer stopped');
    },
  );

  testWidgets('a suspended courier is refused going online with the reason', (
    tester,
  ) async {
    final (_, api, _) = await launch(
      tester,
      before: (api) => api.status = 'SUSPENDED',
    );

    expect(
      find.text('${ar.statusSuspended} · ${ar.vehicleMotorcycle}'),
      findsOneWidget,
    );
    final toggle = tester.widget<FilledButton>(
      find.byKey(const Key('duty-toggle')),
    );
    expect(
      toggle.onPressed,
      isNull,
      reason: 'only approved couriers can go online',
    );
    expect(api.log.where((e) => e.startsWith('PUT')), isEmpty);
  });

  testWidgets('a session that ends between two polls raises no error', (
    tester,
  ) async {
    const poll = Duration(seconds: 5);
    final (backend, _, _) = await launch(
      tester,
      before: (api) => api.availability = 'AVAILABLE',
      jobPoll: poll,
    );

    backend.revoked = true;
    backend.overrides.clear(); // scripted answers would skip the token check
    await tester.pump(poll);
    await settle(tester);

    // An error nobody handled would fail the test by itself.
    expect(find.byKey(const Key('session-ended')), findsOneWidget);
  });

  testWidgets('a session that ends before a location report raises no error', (
    tester,
  ) async {
    final (backend, _, _) = await launch(
      tester,
      before: (api) => api.availability = 'AVAILABLE',
    );

    backend.revoked = true;
    backend.overrides.clear();
    await nextTick(tester);

    expect(find.byKey(const Key('session-ended')), findsOneWidget);
  });

  testWidgets('a session the server ended returns to sign-in and says why', (
    tester,
  ) async {
    final (backend, _, _) = await launch(
      tester,
      before: (api) {
        // Suspension revoked the courier-app sessions (D-022).
        api.backend.revoked = true;
        api.backend.overrides.remove('/api/v1/courier/me');
      },
    );

    expect(find.byKey(const Key('session-ended')), findsOneWidget);
    expect(find.text(ar.sessionEndedNotice), findsOneWidget);
    expect(backend.refreshCalls, 1);
  });

  testWidgets('signing out while online goes offline first', (tester) async {
    final (_, api, _) = await launch(tester);
    await tapText(tester, ar.goOnline);

    await tapText(tester, ar.signOut);

    expect(api.log, contains('PUT false'));
    expect(
      api.log.indexOf('PUT false'),
      greaterThan(api.log.indexOf('PUT true')),
    );
    expect(find.text(ar.signInTitle), findsOneWidget);
    final posts = api.locationPosts;
    await nextTick(tester);
    expect(api.locationPosts, posts);
  });

  testWidgets('follows an English device in English', (tester) async {
    await launch(tester, signedIn: false, locale: null);

    expect(find.text(en.signInTitle), findsOneWidget);
  });
}
