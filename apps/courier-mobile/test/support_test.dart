import 'package:dp_courier/app.dart';
import 'package:dp_courier/core/routing/gate.dart';
import 'package:dp_courier/core/routing/router.dart';
import 'package:dp_mobile_core/support.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/courier_api.dart';

/// T-SUPPORT-002 in the courier app: the wiring of the shared support screens (their states are
/// tested in the customer app).
void main() {
  final arS = SupportStrings.forLocale(const Locale('ar'));
  final enS = SupportStrings.forLocale(const Locale('en'));

  String location(WidgetTester tester) =>
      ProviderScope.containerOf(tester.element(find.byType(CourierApp)))
          .read(routerProvider)
          .state
          .matchedLocation;

  testWidgets('Arabic: the account tab opens support', (tester) async {
    final (backend, _, _) = await launch(tester);
    FakeSupport(backend);
    await tapKey(tester, 'open-account');
    await tapKey(tester, 'open-support');
    expect(find.text(arS.empty), findsOneWidget);
    expect(
      Directionality.of(tester.element(find.text(arS.empty))),
      TextDirection.rtl,
    );
  });

  testWidgets('from the delivery, the ticket names its order', (tester) async {
    final (backend, _, _) = await launch(
      tester,
      locale: const Locale('en'),
      before: (api) => api.deliveryStatus = 'ASSIGNED',
    );
    final support = FakeSupport(backend);
    await tester.scrollUntilVisible(
      find.byKey(const Key('delivery-support')),
      200,
    );
    expect(find.textContaining('\u2066#48213907\u2069'), findsOneWidget);
    await tapKey(tester, 'delivery-support');
    await tester.enterText(find.byKey(const Key('ticket-subject')), 'Closed');
    await tester.enterText(find.byKey(const Key('ticket-body')), 'Shop shut');
    await tapKey(tester, 'send-ticket');
    expect(
      support.opened.single['orderId'],
      'aaaaaaaa-1111-4000-8000-000000000001',
    );
    expect(location(tester), Routes.ticket('opened-1'));
    // The courier app has no order screen to link to.
    expect(find.byKey(const Key('view-order')), findsNothing);
    expect(
      find.text('${enS.aboutOrder} \u2066#48213907\u2069'),
      findsOneWidget,
    );
  });

  testWidgets('a support notification opens its ticket', (tester) async {
    final (backend, _, _) = await launch(
      tester,
      before: (api) => api.notifications.add({
        ...CourierApi.notification('n1', 'SUPPORT_TICKET_RESOLVED', read: true),
        'data': {'ticketId': 't1', 'ticketNumber': '1000'},
      }),
    );
    FakeSupport(backend).add('t1', subject: 'Cash question');
    await tapKey(tester, 'notifications-bell');
    expect(
      find.text(ar.notificationText('SUPPORT_TICKET_RESOLVED')!),
      findsOneWidget,
    );
    await tapKey(tester, 'notification-n1');
    expect(location(tester), Routes.ticket('t1'));
    expect(find.text('Cash question'), findsOneWidget);
    expect(en.notificationText('SUPPORT_TICKET_REPLIED'), isNotNull);
  });
}
