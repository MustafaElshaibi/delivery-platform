import 'package:dp_mobile_core/design.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

/// T-DESIGN-007: things move once and to a purpose, and not at all where motion is unwanted.
void main() {
  Future<void> show(
    WidgetTester tester,
    Widget child, {
    bool still = false,
    TextDirection direction = TextDirection.ltr,
  }) => tester.pumpWidget(
    MaterialApp(
      theme: WasselTheme.light(),
      home: Builder(
        builder: (context) => MediaQuery(
          data: MediaQuery.of(context).copyWith(disableAnimations: still),
          child: Directionality(
            textDirection: direction,
            child: Scaffold(body: Center(child: child)),
          ),
        ),
      ),
    ),
  );

  double opacityOf(WidgetTester tester) => tester
      .widget<Opacity>(
        find.descendant(
          of: find.byType(Appear),
          matching: find.byType(Opacity),
        ),
      )
      .opacity;

  testWidgets('Appear fades in once; still, it is there at once', (
    tester,
  ) async {
    await show(tester, const Appear(child: Text('a')));
    expect(opacityOf(tester), 0);
    await tester.pumpAndSettle();
    expect(opacityOf(tester), 1);

    await show(tester, const SizedBox());
    await show(tester, const Appear(child: Text('a')), still: true);
    expect(opacityOf(tester), 1);
  });

  testWidgets('nothing that repeats runs where motion is unwanted', (
    tester,
  ) async {
    final stops = [
      for (final l in ['a', 'b', 'c', 'd']) JourneyStop(Icons.home, l),
    ];
    await show(
      tester,
      Column(
        children: [
          const Appear(child: Text('here')),
          const Skeleton(child: SkeletonBox(height: 20)),
          JourneyTrack(stops: stops, step: 1),
          const Rotating(
            semanticLabel: 'x',
            children: [Text('one'), Text('two')],
          ),
          const RoadRide(color: Colors.white),
          const Celebration(play: true, child: Text('done')),
        ],
      ),
      still: true,
    );
    await tester.pump(const Duration(seconds: 10));
    expect(tester.hasRunningAnimations, isFalse);
    expect(find.text('one'), findsOneWidget);
    expect(find.text('done'), findsOneWidget);
    expect(find.byKey(const Key('celebration')), findsNothing);
  });

  testWidgets('Rotating shows one after the other and starts again', (
    tester,
  ) async {
    await show(
      tester,
      const Rotating(
        semanticLabel: 'x',
        every: Duration(seconds: 2),
        children: [Text('one'), Text('two')],
      ),
    );
    Future<void> turn() async {
      await tester.pump(const Duration(seconds: 2));
      await tester.pumpAndSettle();
    }

    expect(find.text('one'), findsOneWidget);
    await turn();
    expect(find.text('one'), findsNothing);
    expect(find.text('two'), findsOneWidget);
    await turn();
    expect(find.text('one'), findsOneWidget);
  });

  testWidgets('Celebration plays when it starts and then goes away', (
    tester,
  ) async {
    await show(tester, const Celebration(play: true, child: Text('done')));
    await tester.pump(const Duration(milliseconds: 100));
    expect(find.byKey(const Key('celebration')), findsOneWidget);
    // It never takes the touch from what is under it.
    await tester.tap(find.text('done'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('celebration')), findsNothing);
  });

  for (final direction in TextDirection.values) {
    testWidgets('JourneyTrack starts at the reading start ($direction)', (
      tester,
    ) async {
      await show(
        tester,
        const JourneyTrack(
          step: 1,
          stops: [
            JourneyStop(Icons.home, 'first'),
            JourneyStop(Icons.star, 'last'),
          ],
        ),
        direction: direction,
      );
      await tester.pump(const Duration(seconds: 1));
      expect(
        tester.getCenter(find.text('first')).dx <
            tester.getCenter(find.text('last')).dx,
        direction == TextDirection.ltr,
      );
      await show(tester, const SizedBox());
    });
  }
}
