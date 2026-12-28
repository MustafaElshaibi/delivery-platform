import 'package:dp_courier/app.dart';
import 'package:dp_courier/core/routing/gate.dart';
import 'package:dp_courier/core/routing/router.dart';
import 'package:dp_mobile_core/chat.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/courier_api.dart';

/// T-DELIVERY-015 in the courier app: the wiring of the shared message screen (its states are
/// tested in the customer app).
void main() {
  final en = ChatStrings.forLocale(const Locale('en'));

  Future<CourierApi> start(
    WidgetTester tester, {
    void Function(CourierApi api)? before,
  }) async {
    final (_, api, _) = await launch(
      tester,
      locale: const Locale('en'),
      before: (api) {
        api.deliveryStatus = 'EN_ROUTE';
        before?.call(api);
      },
    );
    return api;
  }

  Future<void> show(WidgetTester tester, String key) async {
    await tester.ensureVisible(find.byKey(Key(key)));
    await tester.pump();
  }

  testWidgets('the courier reads, answers and calls from the messages', (
    tester,
  ) async {
    final api = await start(tester, before: (api) => api.chat.add('Red gate'));
    await show(tester, 'message-customer');
    expect(find.text(en.unread(1)), findsOneWidget);
    await tapKey(tester, 'message-customer');
    expect(
      ProviderScope.containerOf(tester.element(find.byType(CourierApp)))
          .read(routerProvider)
          .state
          .matchedLocation,
      Routes.chat(CourierApi.deliveryId),
    );
    expect(find.text('Fatima'), findsOneWidget);
    expect(find.text('Red gate'), findsOneWidget);
    expect(api.chat.seenUpTo, hasLength(1));

    await tapKey(tester, 'chat-ready-1');
    await tapKey(tester, 'chat-send');
    expect(api.chat.messages.last['body'], en.ready(ChatSide.courier)[1]);
    await tapKey(tester, 'chat-call');
    expect(api.opened.single, Uri.parse('tel:+967771111111'));
  });

  testWidgets('no message button where the market has none', (tester) async {
    await start(tester, before: (api) => api.chatOn = false);
    expect(find.byKey(const Key('call-customer')), findsOneWidget);
    expect(find.byKey(const Key('message-customer')), findsNothing);
  });

  testWidgets('the courier is told what the customer may see', (tester) async {
    await start(tester);
    expect(find.textContaining('first name and number'), findsOneWidget);
  });
}
