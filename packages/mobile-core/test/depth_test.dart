import 'package:dp_mobile_core/design.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

/// T-DESIGN-008: things that lean, sink, turn and roll come to rest, read as one thing, and stand
/// still where motion is unwanted.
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

  testWidgets('a rolling number is read whole, and is plain text at rest', (
    tester,
  ) async {
    final handle = tester.ensureSemantics();
    await show(tester, const RollingText('1,900 YER'));
    expect(find.text('1,900 YER'), findsOneWidget);
    await show(tester, const RollingText('2,100 YER'));
    await tester.pump(const Duration(milliseconds: 100));
    expect(find.text('2,100 YER'), findsNothing);
    expect(find.bySemanticsLabel('2,100 YER'), findsOneWidget);
    await tester.pumpAndSettle();
    expect(find.text('2,100 YER'), findsOneWidget);

    // Arabic text is shaped as a whole: it changes without rolling.
    await show(tester, const RollingText('٢٬١٠٠ ر.ي'));
    await tester.pump(const Duration(milliseconds: 100));
    expect(find.text('٢٬١٠٠ ر.ي'), findsOneWidget);
    handle.dispose();
  });

  testWidgets('nothing moves where motion is unwanted', (tester) async {
    Widget all(int i) => Column(
      children: [
        RollingText('$i'),
        Burst(on: i.isEven, child: const Icon(Icons.favorite)),
        const Bag3D(size: 120),
        SlidingNavBar(
          places: const [
            NavPlace(icon: Icons.home, selectedIcon: Icons.home, label: 'a'),
            NavPlace(icon: Icons.home, selectedIcon: Icons.home, label: 'b'),
          ],
          selected: i % 2,
          onSelect: (_) {},
        ),
      ],
    );
    await show(tester, all(1), still: true);
    await show(tester, all(2), still: true);
    expect(find.text('2'), findsOneWidget);
    // What the test page itself does on its first frame is over by then.
    await tester.pump(const Duration(seconds: 1));
    expect(tester.binding.transientCallbackCount, 0);
  });

  testWidgets('a key tile and what leans still take the tap', (tester) async {
    var taps = 0;
    await show(
      tester,
      KeyTile(
        color: Colors.orange,
        onTap: () => taps++,
        child: const SizedBox.square(dimension: 100),
      ),
    );
    await tester.tapAt(tester.getTopLeft(find.byType(KeyTile)).translate(9, 9));
    await tester.pumpAndSettle();
    expect(taps, 1);
  });

  testWidgets('the button cannot be pressed twice, and ends with a tick', (
    tester,
  ) async {
    var presses = 0;
    Widget button(MorphState state) =>
        MorphButton(label: 'Add', state: state, onPressed: () => presses++);
    await show(tester, button(MorphState.ready));
    await tester.tap(find.text('Add'));
    await show(tester, button(MorphState.busy));
    await tester.pump(const Duration(milliseconds: 500));
    await tester.tap(find.byType(MorphButton));
    expect(presses, 1);
    await show(tester, button(MorphState.done));
    await tester.pumpAndSettle();
    expect(find.byIcon(Icons.check_rounded), findsOneWidget);
    expect(find.text('Add'), findsNothing);
  });

  testWidgets('the bar tells its place to a screen reader and by touch', (
    tester,
  ) async {
    final handle = tester.ensureSemantics();
    var at = 0;
    for (final direction in TextDirection.values) {
      await show(
        tester,
        direction: direction,
        SlidingNavBar(
          places: const [
            NavPlace(icon: Icons.home, selectedIcon: Icons.home, label: 'Home'),
            NavPlace(
              icon: Icons.search,
              selectedIcon: Icons.search,
              label: 'Find',
            ),
          ],
          selected: 0,
          onSelect: (i) => at = i,
        ),
      );
      expect(
        tester.getSemantics(find.bySemanticsLabel(RegExp('^Home'))),
        isSemantics(isSelected: true, isButton: true, hasTapAction: true),
      );
      at = 0;
      await tester.tap(find.text('Find'));
      expect(at, 1);
      expect(
        tester.getSize(find.byType(InkResponse).first).height,
        greaterThanOrEqualTo(48),
      );
    }
    handle.dispose();
  });

  testWidgets('the bag comes back to rest after it was turned', (tester) async {
    await show(tester, const Bag3D());
    await tester.pumpAndSettle();
    await tester.drag(find.byType(Bag3D), const Offset(260, 0));
    await tester.pumpAndSettle();
    expect(tester.binding.transientCallbackCount, 0);
    expect(tester.takeException(), isNull);
  });
}
