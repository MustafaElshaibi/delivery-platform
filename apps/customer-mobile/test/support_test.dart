import 'package:dio/dio.dart';
import 'package:dp_customer/app.dart';
import 'package:dp_customer/core/routing/gate.dart';
import 'package:dp_customer/core/routing/router.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/support.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/harness.dart';
import 'support/shop_api.dart';

/// T-SUPPORT-002: the customer's tickets, from the account area, an order and a notification.
void main() {
  final arS = SupportStrings.forLocale(const Locale('ar'));
  final enS = SupportStrings.forLocale(const Locale('en'));
  const orderId = 'order-1';

  /// A signed-in customer on home.
  Future<(FakeBackend, FakeSupport)> start(
    WidgetTester tester, {
    Locale locale = const Locale('en'),
    void Function(FakeSupport support)? before,
  }) async {
    final backend = FakeBackend(refreshDelay: Duration.zero);
    ShopApi(backend).serveOrder(orderId);
    final support = FakeSupport(backend);
    before?.call(support);
    await launch(
      tester,
      backend: backend,
      store: signedInStore(),
      locale: locale,
    );
    return (backend, support);
  }

  GoRouterOf routerOf(WidgetTester tester) => GoRouterOf(
    ProviderScope.containerOf(tester.element(find.byType(CustomerApp))),
  );

  Future<void> openList(WidgetTester tester) async {
    await tapKey(tester, 'open-account');
    await tapKey(tester, 'account-support');
  }

  testWidgets('Arabic, right to left: account area, empty list', (
    tester,
  ) async {
    await start(tester, locale: const Locale('ar'));
    await openList(tester);
    expect(find.text(arS.empty), findsOneWidget);
    expect(
      Directionality.of(tester.element(find.text(arS.empty))),
      TextDirection.rtl,
    );
  });

  testWidgets('the list pages with the cursor and opens a thread', (
    tester,
  ) async {
    await start(
      tester,
      before: (s) {
        s.pageSize = 1;
        s.add('t1', subject: 'Older one');
        s.add('t2', subject: 'Newer one');
      },
    );
    await openList(tester);
    expect(find.text('Newer one'), findsOneWidget);
    expect(find.text('Older one'), findsNothing);
    await tapKey(tester, 'more-tickets');
    expect(find.text('Older one'), findsOneWidget);
    expect(find.byKey(const Key('more-tickets')), findsNothing);

    await tapKey(tester, 'ticket-t2');
    expect(find.text('The bread was missing.'), findsOneWidget);
    expect(find.text(enS.you), findsOneWidget);
  });

  testWidgets('offline and refused lists say so and can be tried again', (
    tester,
  ) async {
    final (_, support) = await start(
      tester,
      before: (s) => s.listRefusals.add(() => reply(403, failure('FORBIDDEN'))),
    );
    await openList(tester);
    expect(find.text(enS.failure(refusal('FORBIDDEN'))), findsOneWidget);
    support.add('t1', subject: 'Now there');
    await tapText(tester, enS.retry);
    expect(find.text('Now there'), findsOneWidget);
  });

  testWidgets('offline: a list, a thread and a reply say so', (tester) async {
    final (backend, support) = await start(tester, before: (s) => s.add('t1'));
    support.listRefusals.add(() => offline());
    await openList(tester);
    expect(find.text(enS.failure(const NetworkUnavailable())), findsOneWidget);
    await tapText(tester, enS.retry);
    await tapKey(tester, 'ticket-t1');
    support.replyRefusals.add(() => offline());
    await tester.enterText(find.byKey(const Key('reply-text')), 'Kept');
    await tapKey(tester, 'send-reply');
    expect(find.text(enS.failure(const NetworkUnavailable())), findsOneWidget);
    expect(find.text('Kept'), findsOneWidget);

    backend.overrides['/api/v1/support/tickets/t2'] = (_) => offline();
    routerOf(tester).push(Routes.ticket('t2'));
    await settle(tester);
    expect(find.text(enS.retry), findsOneWidget);
  });

  testWidgets('a new ticket is validated, sent once per attempt and opened', (
    tester,
  ) async {
    final (_, support) = await start(tester);
    await openList(tester);
    await tapKey(tester, 'new-ticket');

    await tapKey(tester, 'send-ticket');
    expect(find.text(enS.chooseCategory), findsWidgets);
    expect(find.text(enS.required), findsNWidgets(2));
    expect(support.openKeys, isEmpty);

    await tester.tap(find.byKey(const Key('ticket-category')));
    await settle(tester);
    await tester.tap(find.text(enS.categoryName('PAYMENT')).last);
    await settle(tester);
    await tester.enterText(find.byKey(const Key('ticket-subject')), 'No');
    await tester.enterText(
      find.byKey(const Key('ticket-body')),
      'Charged twice',
    );
    await tapKey(tester, 'send-ticket');
    expect(find.text(enS.subjectRule), findsOneWidget);
    expect(support.openKeys, isEmpty);

    await tester.enterText(
      find.byKey(const Key('ticket-subject')),
      '  Charged twice  ',
    );
    support.openRefusals.addAll([
      () => reply(503, failure('TEMPORARY')),
      () => reply(
        400,
        failure(
          'VALIDATION_FAILED',
          details: [
            {'field': 'body', 'issue': '1 to 4000 characters'},
          ],
        ),
      ),
    ]);
    await tapKey(tester, 'send-ticket');
    await tapKey(tester, 'send-ticket');
    expect(find.text(enS.messageRule), findsOneWidget);
    await tapKey(tester, 'send-ticket');

    // The same content keeps its key across every retry.
    expect(support.openKeys, hasLength(3));
    expect(support.openKeys.toSet(), hasLength(1));
    expect(support.opened.single, {
      'category': 'PAYMENT',
      'subject': 'Charged twice',
      'body': 'Charged twice',
    });
    expect(routerOf(tester).location, Routes.ticket('opened-1'));
    expect(find.text('Charged twice'), findsWidgets);
  });

  testWidgets('the open-ticket cap is explained', (tester) async {
    await start(
      tester,
      before: (s) => s.openRefusals.add(
        () => reply(422, failure('SUPPORT_TOO_MANY_OPEN_TICKETS')),
      ),
    );
    routerOf(tester).push(Routes.newTicket(orderId: orderId));
    await settle(tester);
    await tester.enterText(find.byKey(const Key('ticket-subject')), 'Help me');
    await tester.enterText(find.byKey(const Key('ticket-body')), 'Please');
    await tapKey(tester, 'send-ticket');
    expect(
      find.text(enS.failure(refusal('SUPPORT_TOO_MANY_OPEN_TICKETS'))),
      findsOneWidget,
    );
  });

  testWidgets('from an order the ticket names the order', (tester) async {
    final (_, support) = await start(tester);
    routerOf(tester).push(Routes.order(orderId));
    await settle(tester);
    await tester.scrollUntilVisible(
      find.byKey(const Key('order-support')),
      200,
    );
    await tester.ensureVisible(find.byKey(const Key('order-support')));
    await settle(tester);
    await tapKey(tester, 'order-support');
    expect(find.byKey(const Key('ticket-order')), findsOneWidget);
    await tester.enterText(find.byKey(const Key('ticket-subject')), 'Late');
    await tester.enterText(find.byKey(const Key('ticket-body')), 'Very late');
    await tapKey(tester, 'send-ticket');
    expect(support.opened.single['orderId'], orderId);
    expect(support.opened.single['category'], 'ORDER');

    await tapKey(tester, 'view-order');
    expect(routerOf(tester).location, Routes.order(orderId));
  });

  testWidgets(
    'a reply keeps its key on retry and clears the draft on success',
    (tester) async {
      final (_, support) = await start(
        tester,
        before: (s) {
          s.add(
            't1',
            status: 'RESOLVED',
            messages: [
              FakeSupport.message('m1', 'YOU', 'The bread was missing.'),
              FakeSupport.message('m2', 'SUPPORT', 'We are sorry.'),
            ],
          );
          s.replyRefusals.add(() => reply(503, failure('TEMPORARY')));
        },
      );
      routerOf(tester).push(Routes.ticket('t1'));
      await settle(tester);
      expect(find.text(enS.support), findsOneWidget);
      expect(find.text(enS.replyReopens), findsOneWidget);
      await tester.enterText(
        find.byKey(const Key('reply-text')),
        'Still not ok',
      );
      await tapKey(tester, 'send-reply');
      expect(find.text('Still not ok'), findsOneWidget); // the draft
      await tapKey(tester, 'send-reply');

      expect(support.replyKeys.toSet(), hasLength(1));
      expect(support.replies, ['Still not ok']);
      expect(find.text('Still not ok'), findsOneWidget); // now the message
      expect(find.text(enS.replyReopens), findsNothing);
    },
  );

  testWidgets('a closed ticket and an expired window take no reply', (
    tester,
  ) async {
    await start(
      tester,
      before: (s) {
        s.add('closed', status: 'CLOSED', canReply: false);
        s.add('old', status: 'RESOLVED', canReply: false);
      },
    );
    routerOf(tester).push(Routes.ticket('closed'));
    await settle(tester);
    expect(find.text(enS.closed), findsOneWidget);
    expect(find.byKey(const Key('reply-text')), findsNothing);
    routerOf(tester).push(Routes.ticket('old'));
    await settle(tester);
    expect(find.text(enS.reopenExpired), findsOneWidget);
    expect(find.byKey(const Key('reply-text')), findsNothing);
  });

  testWidgets('a refused reply reads the ticket again and says why', (
    tester,
  ) async {
    final (_, support) = await start(tester, before: (s) => s.add('t1'));
    routerOf(tester).push(Routes.ticket('t1'));
    await settle(tester);
    support.replyRefusals.add(() {
      support.tickets['t1'] = {
        ...support.tickets['t1']!,
        'status': 'CLOSED',
        'canReply': false,
      };
      return reply(409, failure('SUPPORT_TICKET_CLOSED'));
    });
    await tester.enterText(find.byKey(const Key('reply-text')), 'Hello?');
    await tapKey(tester, 'send-reply');
    expect(find.text(enS.closed), findsWidgets);
    expect(find.byKey(const Key('reply-text')), findsNothing);
  });

  testWidgets('a ticket that is not theirs is not found', (tester) async {
    final (backend, _) = await start(tester);
    backend.overrides['/api/v1/support/tickets/none'] = (_) =>
        reply(404, failure('SUPPORT_TICKET_NOT_FOUND'));
    routerOf(tester).push(Routes.ticket('none'));
    await settle(tester);
    expect(
      find.text(enS.failure(refusal('SUPPORT_TICKET_NOT_FOUND'))),
      findsOneWidget,
    );
  });

  testWidgets('tapping a support notification opens its ticket, and a live one '
      'refreshes it without losing the draft', (tester) async {
    final (backend, support) = await start(tester, before: (s) => s.add('t1'));
    final note = {
      'id': 'n1',
      'type': 'SUPPORT_TICKET_REPLIED',
      'data': {'ticketId': 't1', 'ticketNumber': '1000'},
      'createdAt': '2026-12-20T10:00:00.000Z',
      'readAt': '2026-12-20T10:05:00.000Z',
    };
    backend.overrides['/api/v1/me/notifications'] = (_) => reply(
      200,
      ok({
        'items': [note],
        'nextCursor': null,
        'unreadCount': 0,
      }),
    );
    await tester.runAsync(realtime.connect);
    await settle(tester);
    await tester.tap(find.byKey(const ValueKey('notifications-bell')));
    await settle(tester);
    expect(
      find.text(en.notificationText('SUPPORT_TICKET_REPLIED')!),
      findsOneWidget,
    );
    await tester.tap(find.byKey(const ValueKey('notification-n1')));
    await settle(tester);
    expect(routerOf(tester).location, Routes.ticket('t1'));

    await tester.enterText(find.byKey(const Key('reply-text')), 'Half typed');
    support.tickets['t1'] = {
      ...support.tickets['t1']!,
      'messages': [FakeSupport.message('m9', 'SUPPORT', 'A new answer')],
    };
    realtime.emit('notification.created', {
      'notificationId': 'n2',
      'app': 'CUSTOMER_APP',
      'type': 'SUPPORT_TICKET_REPLIED',
    });
    await settle(tester);
    expect(find.text('A new answer'), findsOneWidget);
    expect(find.text('Half typed'), findsOneWidget);
  });
}

/// What Dio raises without a connection.
Never offline() => throw DioException.connectionError(
  requestOptions: RequestOptions(),
  reason: 'offline',
);

/// The app's router, for jumping to a screen and reading where it is.
class GoRouterOf {
  GoRouterOf(this.container);

  final ProviderContainer container;

  String get location => container.read(routerProvider).state.matchedLocation;

  void push(String path) => container.read(routerProvider).push(path);
}

/// A server refusal with [code], to read the message the screens show for it.
ServerRejection refusal(String code) => ServerRejection(
  statusCode: 400,
  code: code,
  message: '',
  requestId: '6f1d2c3b-0000-4000-8000-000000000002',
);
