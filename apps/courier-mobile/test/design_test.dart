import 'dart:io';

import 'package:dp_courier/app.dart';
import 'package:dp_courier/core/routing/gate.dart';
import 'package:dp_courier/core/routing/router.dart';
import 'package:dp_courier/features/earnings/earnings_screen.dart';
import 'package:dp_courier/features/jobs/delivery_steps.dart';
import 'package:dp_courier/features/work/work_screen.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import 'support/courier_api.dart';

/// T-DESIGN-003: the bottom bar, the look that tells the courier app from the customer app, the
/// next step always in reach, and layouts that hold on small phones with large text, in both
/// languages and themes.
void main() {
  // The real font: the test one is a square per letter, far wider than what a phone shows.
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

  GoRouter routerOf(WidgetTester tester) =>
      ProviderScope.containerOf(tester.element(find.byType(CourierApp)))
          .read(routerProvider);

  void phone(
    WidgetTester tester, {
    Size size = const Size(320, 568),
    Brightness brightness = Brightness.light,
    double scale = 1,
  }) {
    tester.view
      ..devicePixelRatio = 1
      ..physicalSize = size;
    tester.platformDispatcher
      ..platformBrightnessTestValue = brightness
      ..textScaleFactorTestValue = scale;
    addTearDown(tester.view.reset);
    addTearDown(tester.platformDispatcher.clearAllTestValues);
  }

  const paid = {
    'deliveryId': 'de1de1de-0000-4000-8000-000000000002',
    'storeName': 'Aden Demo Kitchen',
    'deliveredAt': '2026-11-27T10:30:00.000Z',
    'payoutMinor': '60000',
  };

  testWidgets('the bottom bar switches places and back returns to work first', (
    tester,
  ) async {
    await launch(tester);
    expect(find.byType(WorkScreen), findsOneWidget);

    await tapKey(tester, 'open-earnings');
    expect(find.byType(EarningsScreen), findsOneWidget);
    await tapKey(tester, 'open-account');
    expect(find.text('Saleh'), findsOneWidget);

    await tester.binding.handlePopRoute();
    await settle(tester);
    expect(find.byKey(const Key('duty-toggle')), findsOneWidget);
  });

  testWidgets('burgundy, never the orange of the customer app', (tester) async {
    await launch(tester);
    final palette = tester.element(find.byType(WorkScreen)).palette;
    expect(palette.header, Color(WasselColors.light.deep));
    expect(palette.header, isNot(Color(WasselColors.light.header)));
    expect(find.byType(WasselLogo), findsOneWidget);
    expect(find.bySemanticsLabel('مندوب وصّل'), findsOneWidget);
  });

  testWidgets('a renamed platform shows its name and its accent colour', (
    tester,
  ) async {
    await launch(
      tester,
      branding: const Branding(
        version: '2',
        name: LocalizedName('سريع', 'Saree'),
        customerApp: LocalizedName('سريع', 'Saree'),
        courierApp: LocalizedName('مندوب سريع', 'Saree Courier'),
        primary: 0xFF1D4ED8,
        secondary: 0xFF0F172A,
        accent: 0xFF15803D,
      ),
    );
    expect(find.byType(WasselLogo), findsNothing);
    expect(find.text('مندوب سريع'), findsOneWidget);
    final context = tester.element(find.byType(WorkScreen));
    expect(
      context.palette.header,
      ColorScheme.fromSeed(seedColor: const Color(0xFF15803D)).primary,
    );
  });

  testWidgets(
    'accepting and the next step need no scrolling on a small phone',
    (tester) async {
      phone(tester);
      final (_, api, _) = await launch(
        tester,
        before: (api) => api
          ..availability = 'AVAILABLE'
          ..offering = true,
      );
      expect(
        find.byKey(const Key('offer-accept')).hitTestable(),
        findsOneWidget,
      );
      expect(
        find.byKey(const Key('offer-decline')).hitTestable(),
        findsOneWidget,
      );
      expect(
        tester.getSize(find.byKey(const Key('offer-accept'))).height,
        greaterThanOrEqualTo(60),
      );

      await tester.tap(find.byKey(const Key('offer-accept')));
      await settle(tester);
      expect(api.deliveryStatus, 'ASSIGNED');
      expect(
        find.byKey(const Key('delivery-next')).hitTestable(),
        findsOneWidget,
      );
    },
  );

  testWidgets('a refused hand-back shows its reason once, in the dialog', (
    tester,
  ) async {
    final (_, api, _) = await launch(
      tester,
      before: (api) => api
        ..availability = 'AVAILABLE'
        ..deliveryStatus = 'ASSIGNED',
    );
    await tapKey(tester, 'delivery-secondary');
    await tester.enterText(
      find.byKey(const Key('release-reason')),
      'Flat tyre',
    );
    await settle(tester);
    api.offlineNext = true;
    await tapKey(tester, 'confirm-release');
    expect(find.text(ar.errOffline), findsOneWidget);
  });

  testWidgets("today's pay is on the work screen and counts a new delivery", (
    tester,
  ) async {
    final (_, api, _) = await launch(
      tester,
      before: (api) => api
        ..availability = 'AVAILABLE'
        ..deliveryStatus = 'EN_ROUTE',
    );
    // The job comes first.
    expect(find.byKey(const Key('today-earnings')), findsNothing);

    await tapKey(tester, 'delivery-next');
    api.earned.add(paid);
    await tapKey(tester, 'confirm-delivered');
    expect(find.text(ar.job.deliveryDone), findsOneWidget);
    final today = find.byKey(const Key('today-earnings'));
    expect(
      find.descendant(of: today, matching: find.textContaining('600.00')),
      findsOneWidget,
    );

    await tapKey(tester, 'today-earnings');
    expect(find.byType(EarningsScreen), findsOneWidget);
  });

  testWidgets('without the earnings answer the work screen still works', (
    tester,
  ) async {
    await launch(
      tester,
      before: (api) =>
          api.backend.overrides['/api/v1/courier/earnings'] = (_) =>
              reply(500, failure('INTERNAL')),
    );
    expect(find.byKey(const Key('today-earnings')), findsNothing);
    expect(find.byKey(const Key('duty-toggle')), findsOneWidget);
  });

  test('a status from a newer server keeps its name and offers no action', () {
    final step = DeliveryStep.of('SOMETHING_NEW', ar.job);
    expect(step.title, 'SOMETHING_NEW');
    expect(step.index, isNull);
    expect(step.action, isNull);
  });

  // An overflow fails the test by itself.
  for (final (name, locale, brightness, scale) in [
    ('Arabic, light', const Locale('ar'), Brightness.light, 1.0),
    ('Arabic, large text', const Locale('ar'), Brightness.light, 1.6),
    ('English, dark, large text', const Locale('en'), Brightness.dark, 1.6),
  ]) {
    void everything(CourierApi api) => api
      ..availability = 'AVAILABLE'
      ..pinRequired = true
      ..earned.add(paid)
      ..additions = {
        'waiting': {
          'perMinuteMinor': '1000',
          'graceMinutes': 10,
          'capMinor': '20000',
        },
        'failedDeliveryMinor': '5000',
        'returnTripMinor': '7000',
      };

    testWidgets('screens fit a 320 px phone: $name', (tester) async {
      phone(tester, brightness: brightness, scale: scale);
      await launch(tester, locale: locale, before: everything);
      expect(
        Theme.of(tester.element(find.byType(WorkScreen))).brightness,
        brightness,
      );
      for (final place in [
        Routes.work,
        Routes.earnings,
        Routes.account,
        Routes.notifications,
        Routes.nominations,
      ]) {
        routerOf(tester).go(place);
        await settle(tester);
        expect(tester.takeException(), isNull, reason: place);
      }
    });

    testWidgets('signing in fits a 320 px phone: $name', (tester) async {
      phone(tester, brightness: brightness, scale: scale);
      await launch(tester, signedIn: false, locale: locale);
      expect(find.byKey(const Key('phone')), findsOneWidget);
      expect(tester.takeException(), isNull);
    });

    testWidgets('a job fits a 320 px phone: $name', (tester) async {
      phone(tester, brightness: brightness, scale: scale);
      final (_, api, _) = await launch(
        tester,
        locale: locale,
        before: (api) {
          everything(api);
          api.offering = true;
        },
      );
      expect(find.byKey(const Key('offer-extras')), findsOneWidget);
      expect(tester.takeException(), isNull, reason: 'offer');
      await tapKey(tester, 'offer-accept');
      for (final (status, order) in [
        ('AT_STORE', 'PREPARING'),
        ('PICKED_UP', 'READY'),
        ('EN_ROUTE', 'READY'),
      ]) {
        api
          ..deliveryStatus = status
          ..orderStatus = order;
        await pollJobs(tester);
        expect(tester.takeException(), isNull, reason: status);
      }
      await tapKey(tester, 'delivery-next');
      expect(find.byKey(const Key('delivery-pin')), findsOneWidget);
      expect(tester.takeException(), isNull, reason: 'handover sheet');
      await tester.binding.handlePopRoute();
      await settle(tester);
      await tapKey(tester, 'delivery-secondary');
      await tapKey(tester, 'cause-CUSTOMER_UNREACHABLE');
      expect(tester.takeException(), isNull, reason: 'problem sheet');
    });
  }
}
