import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/courier_api.dart';

/// T-ORDER-017: what the customer asked for at the door, in the courier's own language.
void main() {
  Future<void> open(
    WidgetTester tester,
    List<String> instructions, {
    Locale locale = const Locale('ar'),
  }) => launch(
    tester,
    locale: locale,
    before: (api) {
      api.availability = 'AVAILABLE';
      api.deliveryStatus = 'EN_ROUTE';
      api.instructions = instructions;
    },
  );

  testWidgets('both are shown; a code of a newer server is left out', (
    tester,
  ) async {
    await open(tester, ['CALL_ON_ARRIVAL', 'DO_NOT_RING', 'SOMETHING_NEW']);
    expect(find.text(ar.job.callOnArrival), findsOneWidget);
    expect(find.text(ar.job.doNotRing), findsOneWidget);
    expect(find.textContaining('SOMETHING_NEW'), findsNothing);
  });

  testWidgets('nothing is shown when nothing was asked', (tester) async {
    await open(tester, const []);
    expect(find.text(ar.job.callOnArrival), findsNothing);
    expect(find.text(ar.job.doNotRing), findsNothing);
  });

  for (final language in ['ar', 'en']) {
    testWidgets('small screen and large text without overflow ($language)', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(320, 568);
      tester.view.devicePixelRatio = 1;
      tester.platformDispatcher.textScaleFactorTestValue = 2;
      addTearDown(tester.view.reset);
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
      await open(tester, [
        'CALL_ON_ARRIVAL',
        'DO_NOT_RING',
      ], locale: Locale(language));
      expect(tester.takeException(), isNull);
    });
  }
}
