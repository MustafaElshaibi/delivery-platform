import 'dart:io';

import 'package:dp_mobile_core/design.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/courier_api.dart';

/// D-175: the courier sees when the customer expects the order, and calmly when that has passed.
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

  // A local moment, so the words do not depend on the machine's zone.
  Map<String, Object?> due({bool late = false}) {
    final latest = DateTime(2026, 12, 30, 17, 45);
    return {
      'earliest': latest
          .subtract(const Duration(minutes: 10))
          .toUtc()
          .toIso8601String(),
      'latest': latest.toUtc().toIso8601String(),
      'isLate': late,
    };
  }

  Future<void> open(
    WidgetTester tester, {
    required bool offered,
    required Map<String, Object?>? arrival,
    Locale locale = const Locale('ar'),
  }) => launch(
    tester,
    locale: locale,
    before: (api) {
      api
        ..availability = 'AVAILABLE'
        ..arrival = arrival;
      if (offered) {
        api.offering = true;
      } else {
        api
          ..deliveryStatus = 'ASSIGNED'
          ..orderStatus = 'PREPARING';
      }
    },
  );

  String time(WidgetTester tester, Finder at) =>
      MaterialLocalizations.of(tester.element(at))
          .formatTimeOfDay(const TimeOfDay(hour: 17, minute: 45));

  for (final (offered, card, shown) in [
    (true, 'offer-card', 'offer-expected-by'),
    (false, 'delivery-card', 'delivery-expected-by'),
  ]) {
    for (final (locale, strings) in [
      (const Locale('ar'), ar),
      (const Locale('en'), en),
    ]) {
      for (final past in [false, true]) {
        testWidgets(
          '${locale.languageCode}: the $card ${past ? 'late' : 'in time'}',
          (tester) async {
            await open(
              tester,
              offered: offered,
              arrival: due(late: past),
              locale: locale,
            );
            final at = find.byKey(Key(shown));
            final clock = time(tester, at);
            expect(clock, contains('5:45'));
            final words = find.text(
              past
                  ? strings.job.lateSince(clock)
                  : strings.job.expectedBy(clock),
            );
            expect(words, findsOneWidget);
            final context = tester.element(at);
            expect(
              tester.widget<Text>(words).style?.color,
              past
                  ? toneColors(context, Tone.waiting).foreground
                  : Theme.of(context).colorScheme.onSurfaceVariant,
            );
          },
        );
      }
    }

    testWidgets('no line on the $card of an order without an arrival time', (
      tester,
    ) async {
      await open(tester, offered: offered, arrival: null);
      expect(find.byKey(Key(card)), findsOneWidget);
      expect(find.byKey(Key(shown)), findsNothing);
    });

    testWidgets('a late $card keeps whole at 320 px with twice the text', (
      tester,
    ) async {
      tester.view
        ..devicePixelRatio = 1
        ..physicalSize = const Size(320, 568);
      tester.platformDispatcher.textScaleFactorTestValue = 2;
      addTearDown(tester.view.reset);
      addTearDown(tester.platformDispatcher.clearAllTestValues);
      await open(tester, offered: offered, arrival: due(late: true));
      expect(tester.takeException(), isNull);
      expect(find.byKey(Key(shown), skipOffstage: false), findsOneWidget);
    });
  }
}
