// What both apps' integration journeys share (docs/testing.md "Mobile integration tests"). Test
// code only: it lives outside `lib`, so it is never part of an app.
import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

const _controlUrl = String.fromEnvironment('CONTROL_URL');
const _artifacts = String.fromEnvironment('ARTIFACTS');

/// The runner's control server (scripts/mobile-integration): the store, Operations and the SMS
/// inbox of a journey.
class Control {
  Control() {
    if (_controlUrl.isEmpty) {
      throw StateError('Run these journeys with `pnpm mobile:integration`.');
    }
  }

  final _client = HttpClient();

  Future<Map<String, Object?>> call(
    String operation, [
    Map<String, String> args = const {},
  ]) async {
    final request = await _client.postUrl(Uri.parse('$_controlUrl/$operation'));
    request.write(jsonEncode(args));
    final response = await request.close();
    final body = jsonDecode(
      await response.transform(utf8.decoder).join(),
    ) as Map<String, Object?>;
    if (response.statusCode != 200) throw StateError('${body['error']}');
    return body;
  }

  Future<void> signal(String name, [String value = '']) =>
      call('signal', {'name': name, 'value': value});

  /// The value the other app signalled, pumping meanwhile so this app stays alive.
  Future<String> waitFor(WidgetTester tester, String name) async {
    final deadline = DateTime.now().add(const Duration(minutes: 8));
    while (DateTime.now().isBefore(deadline)) {
      final answer = await call('wait', {'name': name});
      if (answer['pending'] != true) return answer['value']! as String;
      await tester.pump(const Duration(milliseconds: 100));
    }
    throw StateError('The other app never signalled "$name"');
  }
}

/// Draws frames until [finder] matches. Real time passes: the API is real.
/// pumpAndSettle cannot be used, progress indicators animate forever.
Future<void> waitFor(
  WidgetTester tester,
  Finder finder, {
  Duration timeout = const Duration(seconds: 30),
}) async {
  final deadline = DateTime.now().add(timeout);
  while (finder.evaluate().isEmpty) {
    if (DateTime.now().isAfter(deadline)) {
      throw TestFailure('Not shown within ${timeout.inSeconds} s: $finder');
    }
    await tester.pump(const Duration(milliseconds: 100));
  }
  await pause(tester);
}

/// Lets a route or sheet transition finish.
Future<void> pause(WidgetTester tester, [int milliseconds = 400]) async {
  final end = DateTime.now().add(Duration(milliseconds: milliseconds));
  while (DateTime.now().isBefore(end)) {
    await tester.pump(const Duration(milliseconds: 50));
  }
}

/// Waits for [finder], scrolls it into view and taps it, once it is enabled.
Future<void> tap(WidgetTester tester, Finder finder) async {
  await waitFor(tester, finder);
  await tester.ensureVisible(finder.first);
  await pause(tester, 200);
  await tester.tap(finder.first);
  await pause(tester);
}

Future<void> tapKey(WidgetTester tester, String key) =>
    tap(tester, find.byKey(Key(key)));

Future<void> type(WidgetTester tester, String key, String text) async {
  final field = find.byKey(Key(key));
  await waitFor(tester, field);
  await tester.ensureVisible(field);
  await tester.enterText(field, text);
  await pause(tester, 100);
}

final _boundary = GlobalKey();

/// The app under test, inside the boundary a failure screenshot is taken from.
Widget underTest(Widget app) => RepaintBoundary(key: _boundary, child: app);

/// One journey. On failure it leaves a screenshot and the texts on screen in the runner's
/// artifacts folder, then fails as usual. [body] gets no state from another journey.
void journey(String name, Future<void> Function(WidgetTester tester) body) {
  testWidgets(name, (tester) async {
    try {
      await body(tester);
    } catch (_) {
      await _capture(tester, name);
      rethrow;
    } finally {
      // Unmount, so no timer or socket of this app lives into the next journey.
      await tester.pumpWidget(const SizedBox());
      await pause(tester);
    }
  }, timeout: const Timeout(Duration(minutes: 10)));
}

Future<void> _capture(WidgetTester tester, String name) async {
  if (_artifacts.isEmpty) return;
  final file = '$_artifacts/${name.replaceAll(RegExp(r'[^A-Za-z0-9]+'), '-')}';
  try {
    final texts = find
        .byType(Text)
        .evaluate()
        .map((e) => (e.widget as Text).data)
        .nonNulls
        .join('\n');
    File('$file.txt').writeAsStringSync(texts);
    final boundary =
        _boundary.currentContext!.findRenderObject()! as RenderRepaintBoundary;
    final image = await boundary.toImage();
    final png = await image.toByteData(format: ui.ImageByteFormat.png);
    File('$file.png').writeAsBytesSync(png!.buffer.asUint8List());
  } on Object catch (error) {
    // The test's own failure matters more than a missing screenshot.
    debugPrint('No failure capture: $error');
  }
}

Future<void> waitUntilGone(
  WidgetTester tester,
  Finder finder, {
  Duration timeout = const Duration(seconds: 60),
}) async {
  final deadline = DateTime.now().add(timeout);
  while (finder.evaluate().isNotEmpty) {
    if (DateTime.now().isAfter(deadline)) {
      throw TestFailure('Still shown after ${timeout.inSeconds} s: $finder');
    }
    await tester.pump(const Duration(milliseconds: 100));
  }
  await pause(tester);
}
