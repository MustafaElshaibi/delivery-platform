import 'package:dp_customer/app.dart';
import 'package:dp_customer/core/external_apps.dart';
import 'package:dp_customer/core/routing/gate.dart';
import 'package:dp_customer/core/routing/router.dart';
import 'package:dp_mobile_core/chat.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/harness.dart';
import 'support/shop_api.dart';

/// T-DELIVERY-015: the courier's first name, a call and messages on the order, and the shared
/// message screen in every state.
void main() {
  const orderId = 'order-1';
  const phone = '+967770000001';
  final en = ChatStrings.forLocale(const Locale('en'));
  final ar = ChatStrings.forLocale(const Locale('ar'));

  late FakeChat chat;
  late List<String> dialled;
  Map<String, Object?>? courier;
  var contactLoads = 0;

  Future<void> start(
    WidgetTester tester, {
    Locale locale = const Locale('en'),
    bool dials = true,
    String deliveryStatus = 'ASSIGNED',
    void Function()? before,
    bool page = false,
  }) async {
    final backend = FakeBackend(refreshDelay: Duration.zero);
    dialled = [];
    contactLoads = 0;
    courier = {
      'name': 'Salem',
      'vehicleType': 'MOTORCYCLE',
      'phone': phone,
      'chat': true,
    };
    ShopApi(backend);
    backend.overrides['/api/v1/orders/$orderId'] = (_) => reply(
      200,
      ok({
        ...ShopApi.order(orderId),
        'status': 'ACCEPTED',
        'customerStatus': 'PREPARING',
        'deliveryStatus': deliveryStatus,
      }),
    );
    chat = FakeChat(backend, '/api/v1/orders/$orderId/messages');
    backend.overrides['/api/v1/orders/$orderId/courier'] = (_) {
      contactLoads++;
      final c = courier;
      return reply(200, ok(c == null ? null : {...c, 'unread': chat.unread}));
    };
    before?.call();
    await launch(
      tester,
      backend: backend,
      store: signedInStore(),
      locale: locale,
      overrides: [
        diallerProvider.overrideWithValue((phone) async {
          dialled.add(phone);
          return dials;
        }),
      ],
    );
    ProviderScope.containerOf(tester.element(find.byType(CustomerApp)))
        .read(routerProvider)
        .go(page ? Routes.orderChat(orderId) : Routes.order(orderId));
    await settle(tester);
  }

  Future<void> show(WidgetTester tester, String key) async {
    await tester.ensureVisible(find.byKey(Key(key)));
    await tester.pump();
  }

  String textOf(WidgetTester tester, String key) =>
      tester.widget<Text>(find.byKey(Key(key))).data!;

  testWidgets('names the courier and opens the dialler', (tester) async {
    await start(tester);
    await show(tester, 'call-courier');
    expect(textOf(tester, 'courier-name'), 'Salem');
    expect(textOf(tester, 'courier-vehicle'), 'Motorcycle');
    await tapKey(tester, 'call-courier');
    expect(dialled, [phone]);
  });

  testWidgets('shows the number when the phone cannot dial', (tester) async {
    await start(tester, dials: false);
    await show(tester, 'call-courier');
    await tapKey(tester, 'call-courier');
    expect(find.textContaining(phone), findsOneWidget);
  });

  testWidgets('no courier, no card; it appears when one takes the order', (
    tester,
  ) async {
    await start(tester, before: () => courier = null);
    expect(find.byKey(const Key('order-courier')), findsNothing);

    courier = {
      'name': 'Salem',
      'vehicleType': 'CAR',
      'phone': phone,
      'chat': true,
    };
    realtime.emit('delivery.status_changed', {'orderId': orderId});
    await settle(tester);
    await show(tester, 'order-courier');
    expect(textOf(tester, 'courier-vehicle'), 'Car');
  });

  testWidgets('nothing is asked for before a delivery exists', (tester) async {
    await start(tester, deliveryStatus: 'DELIVERED');
    expect(contactLoads, 0);
  });

  testWidgets('shows only what the market allows', (tester) async {
    await start(
      tester,
      before: () => courier = {
        'name': null,
        'vehicleType': 'BICYCLE',
        'phone': null,
        'chat': false,
      },
    );
    await show(tester, 'order-courier');
    expect(textOf(tester, 'courier-name'), 'Bicycle');
    expect(find.byKey(const Key('call-courier')), findsNothing);
    expect(find.byKey(const Key('message-courier')), findsNothing);
  });

  testWidgets('a new message counts on the order, and reading clears it', (
    tester,
  ) async {
    await start(tester);
    expect(find.byKey(const Key('courier-unread')), findsNothing);
    chat.add('I am outside');
    realtime.emit('delivery.messages_changed', {'orderId': orderId});
    await settle(tester);
    await show(tester, 'message-courier');
    expect(textOf(tester, 'courier-unread'), en.unread(1));

    await tapKey(tester, 'message-courier');
    expect(find.text('I am outside'), findsOneWidget);
    expect(find.text(en.supportCanRead), findsOneWidget);
    expect(chat.seenUpTo, [chat.messages.single['id']]);
    await tester.pageBack();
    await settle(tester);
    expect(find.byKey(const Key('courier-unread')), findsNothing);
  });

  testWidgets('writes, and shows when the message was seen', (tester) async {
    await start(tester, page: true);
    expect(find.text(en.empty(ChatSide.customer)), findsOneWidget);
    await tester.enterText(find.byKey(const Key('chat-text')), ' Red gate ');
    await tester.pump();
    await tapKey(tester, 'chat-send');
    expect(find.text('Red gate'), findsOneWidget);
    expect(find.textContaining(en.sent), findsOneWidget);
    expect(
      tester
          .widget<TextField>(find.byKey(const Key('chat-text')))
          .controller!
          .text,
      isEmpty,
    );
    chat.messages.single['seen'] = true;
    realtime.emit('delivery.messages_changed', {'orderId': orderId});
    await settle(tester);
    expect(find.textContaining(en.seen), findsOneWidget);
  });

  testWidgets('a retry after a lost answer sends the message once', (
    tester,
  ) async {
    await start(tester, page: true, before: () => chat.loseAnswers = 1);
    await tester.enterText(find.byKey(const Key('chat-text')), 'Red gate');
    await tester.pump();
    await tapKey(tester, 'chat-send');
    expect(find.byKey(const Key('chat-problem')), findsOneWidget);
    // Typed text stays; the same message keeps its key.
    await tapKey(tester, 'chat-send');
    expect(chat.keys, hasLength(2));
    expect(chat.keys.toSet(), hasLength(1));
    expect(chat.messages, hasLength(1));
    expect(find.byKey(const Key('chat-problem')), findsNothing);
  });

  testWidgets('a ready message fills the box and is not sent by itself', (
    tester,
  ) async {
    await start(tester, page: true);
    await tapKey(tester, 'chat-ready-0');
    expect(chat.keys, isEmpty);
    expect(find.text(en.ready(ChatSide.customer).first), findsOneWidget);
    await tapKey(tester, 'chat-send');
    expect(chat.messages.single['body'], en.ready(ChatSide.customer).first);
  });

  testWidgets('closes when the delivery ends while it is open', (tester) async {
    await start(tester, page: true, before: () => chat.add('On my way'));
    await tester.enterText(find.byKey(const Key('chat-text')), 'Wait');
    await tester.pump();
    chat
      ..open = false
      ..refusals.add(() => reply(409, failure('DELIVERY_CHAT_CLOSED')));
    await tapKey(tester, 'chat-send');
    expect(find.byKey(const Key('chat-closed')), findsOneWidget);
    expect(find.byKey(const Key('chat-text')), findsNothing);
    expect(find.text('On my way'), findsNothing);
  });

  testWidgets('without the live connection it asks again by itself', (
    tester,
  ) async {
    await start(tester, page: true);
    chat.add('Where is the door?');
    await tester.pump(const Duration(seconds: 16));
    await settle(tester);
    expect(find.text('Where is the door?'), findsOneWidget);
  });

  testWidgets('Arabic: right to left, large text and tap sizes hold', (
    tester,
  ) async {
    final handle = tester.ensureSemantics();
    tester.platformDispatcher.textScaleFactorTestValue = 2;
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    await start(
      tester,
      locale: const Locale('ar'),
      before: () => chat.add('I am outside'),
    );
    await show(tester, 'message-courier');
    expect(tester.takeException(), isNull);
    await tapKey(tester, 'message-courier');
    expect(find.text(ar.supportCanRead), findsOneWidget);
    // An English message keeps its own direction on an Arabic screen.
    expect(
      tester.widget<Text>(find.text('I am outside')).textDirection,
      TextDirection.ltr,
    );
    await expectLater(tester, meetsGuideline(androidTapTargetGuideline));
    await expectLater(tester, meetsGuideline(labeledTapTargetGuideline));
    expect(tester.takeException(), isNull);
    handle.dispose();
  });
}
