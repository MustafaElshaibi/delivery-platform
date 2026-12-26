import 'dart:io';

import 'package:dp_mobile_core/design.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/courier_api.dart';

/// T-ORDER-011: the courier sees the time the customer chose, on the store city's clock, on the
/// offer and on the current delivery. The words never depend on the phone's zone.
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

  const oneEn = 'Wednesday 30 December, 1:00–2:00\u00a0pm';
  const oneAr = 'الأربعاء 30 ديسمبر، من 1:00 إلى 2:00\u00a0م';

  Future<void> open(
    WidgetTester tester, {
    required bool offered,
    required Map<String, Object?>? window,
    Locale locale = const Locale('ar'),
  }) async {
    await launch(
      tester,
      locale: locale,
      before: (api) {
        api
          ..availability = 'AVAILABLE'
          ..window = window;
        if (offered) {
          api.offering = true;
        } else {
          api
            ..deliveryStatus = 'ASSIGNED'
            ..orderStatus = 'PREPARING';
        }
      },
    );
  }

  for (final (offered, card, shown) in [
    (true, 'offer-card', 'offer-window'),
    (false, 'delivery-card', 'delivery-window'),
  ]) {
    for (final (locale, strings, window, direction) in [
      (const Locale('ar'), ar, oneAr, TextDirection.rtl),
      (const Locale('en'), en, oneEn, TextDirection.ltr),
    ]) {
      testWidgets('${locale.languageCode}: the time on the $card', (
        tester,
      ) async {
        await open(
          tester,
          offered: offered,
          window: CourierApi.oneOClock,
          locale: locale,
        );
        expect(find.text(window), findsOneWidget);
        expect(find.text(strings.job.scheduledHint), findsOneWidget);
        expect(
          Directionality.of(tester.element(find.byKey(Key(shown)))),
          direction,
        );
      });
    }

    testWidgets('nothing about a time on the $card of an order for now', (
      tester,
    ) async {
      await open(tester, offered: offered, window: null);
      expect(find.byKey(Key(card)), findsOneWidget);
      expect(find.byKey(Key(shown)), findsNothing);
    });

    testWidgets('unreadable fields leave the $card as it was', (tester) async {
      await open(
        tester,
        offered: offered,
        window: {...CourierApi.oneOClock, 'localStart': 'soon'},
      );
      expect(find.byKey(Key(card)), findsOneWidget);
      expect(find.text(ar.job.scheduledHint), findsNothing);
      expect(tester.takeException(), isNull);
    });

    testWidgets('large text on a small phone keeps the $card whole', (
      tester,
    ) async {
      tester.view
        ..devicePixelRatio = 1
        ..physicalSize = const Size(320, 568);
      tester.platformDispatcher.textScaleFactorTestValue = 2;
      addTearDown(tester.view.reset);
      addTearDown(tester.platformDispatcher.clearAllTestValues);
      await open(tester, offered: offered, window: CourierApi.oneOClock);
      expect(tester.takeException(), isNull);
      expect(find.byKey(Key(shown), skipOffstage: false), findsOneWidget);
    });
  }
}
