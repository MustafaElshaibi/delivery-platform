// Session, offline and Arabic journeys of the customer app. Each starts its own app.
import 'package:dp_customer/core/l10n/app_strings.dart';
import 'package:dp_customer/features/notifications/notifications_screen.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:material_ui/material_ui.dart';

import '../../../packages/mobile-core/integration_support/harness.dart';
import 'app.dart';

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();
  final control = Control();

  Future<({String phone, String password})> account() async {
    final made = await control.call('customer');
    return (
      phone: made['phone']! as String,
      password: made['password']! as String,
    );
  }

  journey('an expired access token is refreshed without a new sign-in', (
    tester,
  ) async {
    // The shortest lifetime the API allows.
    await control.call('startApi', {'accessTokenTtl': '60'});
    final who = await account();
    final customer = Customer(tester);
    final store = MemoryTokenStore();
    // A device whose clock runs behind: the app believes the token is still good, so the
    // server is the one that refuses it.
    var lag = Duration.zero;
    await customer.launch(
      store: store,
      now: () => DateTime.now().subtract(lag),
    );
    await customer.signIn(who.phone, who.password);
    final before = (await store.read())!;

    // Past the minute, and past the 5 s of clock skew the API tolerates.
    await pause(tester, 68000);
    lag = const Duration(hours: 1);
    await tapKey(tester, 'open-orders');
    await waitFor(tester, find.text(customer.s.noOrders));

    final after = (await store.read())!;
    expect(after.sessionId, before.sessionId);
    expect(after.refreshToken, isNot(before.refreshToken));
    expect(customer.phoneField, findsNothing);
    await control.call('startApi');
  });

  journey('a session ended on the server sends the app to sign-in', (
    tester,
  ) async {
    final who = await account();
    final customer = Customer(tester);
    final store = MemoryTokenStore();
    await customer.launch(store: store);
    await customer.signIn(who.phone, who.password);

    await control.call('endOtherSessions', {
      'phone': who.phone,
      'password': who.password,
    });
    await tap(tester, find.byType(NotificationsBell));

    await waitFor(tester, customer.phoneField);
    expect(find.text(customer.s.signInTitle), findsWidgets);
    expect(await store.read(), isNull);
  });

  journey('offline shows a retry, and a retried order is placed once', (
    tester,
  ) async {
    final shop = await Shop.load(control);
    final who = await account();
    final customer = Customer(tester);
    final s = customer.s;
    final store = MemoryTokenStore();
    await customer.launch(store: store);
    await customer.signIn(who.phone, who.password);
    await waitFor(tester, find.text('${s.deliverTo}: Home'));

    // A screen opened while the API is down.
    await control.call('stopApi');
    await tapKey(tester, 'open-orders');
    final retry = find.widgetWithText(FilledButton, s.retry);
    await waitFor(tester, retry);
    await control.call('startApi');
    // The live connection may come back first and reload the screen by itself. Look and tap
    // with no frame in between.
    if (retry.evaluate().isNotEmpty) await tester.tap(retry);
    await waitFor(tester, find.text(s.noOrders));

    // The app started while the API is down, still signed in.
    await control.call('stopApi');
    await tester.pumpWidget(const SizedBox());
    await customer.launch(store: store);
    await waitFor(tester, find.text(s.loadFailed));
    await control.call('startApi');
    await tap(tester, retry);
    await waitFor(tester, find.text('${s.deliverTo}: Home'));

    // The order reaches the API and the answer is lost; the customer presses again.
    await customer.fillCart(shop);
    await customer.openCheckout();
    final lostBefore = (await control.call('lost'))['count']! as int;
    await control.call('loseNext', {'requestLine': 'POST /api/v1/orders'});
    await customer.placeOrder();
    final button = find.widgetWithText(FilledButton, s.placeOrder);
    await waitFor(tester, button);
    expect((await control.call('lost'))['count'], lostBefore + 1);
    expect(find.text(s.orderPlacedTitle), findsNothing);
    await customer.placeOrder();
    await waitFor(tester, find.text(s.orderPlacedTitle));

    final placed = await control.call('orders', {'phone': who.phone});
    expect(placed['orders'], hasLength(1));
  });

  journey('a customer orders in Arabic, right to left', (tester) async {
    final shop = await Shop.load(control);
    final who = await account();
    final customer = Customer(tester, language: 'ar');
    final s = customer.s;
    await customer.launch();
    await waitFor(tester, find.text(s.signInTitle));
    expect(
      Directionality.of(tester.element(customer.phoneField)),
      TextDirection.rtl,
    );
    await customer.signIn(who.phone, who.password);
    await waitFor(tester, find.text('${s.deliverTo}: Home'));
    await customer.fillCart(shop);
    await customer.openCheckout();
    await customer.placeOrder();
    await waitFor(tester, find.text(s.orderPlacedTitle));
    expect(
      find.text(s.orderStatus('WAITING_FOR_STORE')),
      findsOneWidget,
      reason: 'the order status is shown in Arabic',
    );
    expect(
      s.orderPlacedTitle,
      isNot(AppStrings.forLocale(const Locale('en')).orderPlacedTitle),
    );
    expect(
      Directionality.of(tester.element(find.text(s.orderPlacedTitle))),
      TextDirection.rtl,
    );
  });

  journey('a customer cancels an order the store has not accepted', (
    tester,
  ) async {
    final shop = await Shop.load(control);
    final who = await account();
    final customer = Customer(tester);
    final s = customer.s;
    await customer.launch();
    await customer.signIn(who.phone, who.password);
    await waitFor(tester, find.text('${s.deliverTo}: Home'));
    await customer.fillCart(shop);
    await customer.openCheckout();
    await customer.placeOrder();
    await waitFor(tester, find.text(s.orderPlacedTitle));

    await tapKey(tester, 'cancel-order');
    await waitFor(tester, find.text(s.cancelOrderNoFee));
    await tapKey(tester, 'cancel-confirm');
    await waitFor(tester, find.text(s.orderStatus('CANCELLED')));
    expect(find.byKey(const Key('cancel-order')), findsNothing);

    final placed = await control.call('orders', {'phone': who.phone});
    expect((placed['orders']! as List<Object?>).single, {
      'id': isNotEmpty,
      'status': 'CANCELLED',
    });
  });

  journey('a customer accepts a changed order, then the store accepts it', (
    tester,
  ) async {
    final placed = await control.call('askMeOrder');
    final orderId = placed['orderId']! as String;
    final customer = Customer(tester);
    final s = customer.s;
    await customer.launch();
    await customer.signIn(
      placed['phone']! as String,
      placed['password']! as String,
    );
    await tap(tester, find.byKey(const Key('active-order')));
    await waitFor(tester, find.text(s.orderStatus('WAITING_FOR_STORE')));

    // Reported while the order is on screen: the live connection brings the question.
    await control.call('reportMissing', {'orderId': orderId});
    await waitFor(tester, find.byKey(const Key('amendment-card')));
    expect(find.text(s.amReduced(2, 1)), findsOneWidget);
    final total = tester
        .widgetList<Text>(
          find.descendant(
            of: find.byKey(const Key('amendment-new-total')),
            matching: find.byType(Text),
          ),
        )
        .last
        .data!;
    await tap(tester, find.byKey(const Key('amendment-accept')));
    await waitFor(tester, find.text(s.orderStatus('WAITING_FOR_STORE')));
    expect(find.byKey(const Key('amendment-card')), findsNothing);
    // The order now shows the total the card promised.
    expect(find.text(total), findsOneWidget);

    final seen = await control.call('storeAccepts', {'orderId': orderId});
    expect(seen['status'], 'ACCEPTED');
    expect(seen['payableMinor'], isNot(seen['confirmedPayableMinor']));
    // The amount the customer was shown is the amount the store sees.
    final digits = total.replaceAll(RegExp('[^0-9]'), '');
    expect(digits, seen['payableMinor']);
    await waitFor(tester, find.text(s.orderStatus('BEING_PREPARED')));
  });

  journey('a customer orders for later, and cancels after the store accepts', (
    tester,
  ) async {
    final made = await control.call('laterStore');
    final shop = Shop.plain(
      made['storeName']! as String,
      made['productName']! as String,
    );
    final customer = Customer(tester);
    final s = customer.s;
    await customer.launch();
    await customer.signIn(
      made['phone']! as String,
      made['password']! as String,
    );
    await waitFor(tester, find.text('${s.deliverTo}: Home'));
    await customer.fillCart(shop);
    await customer.openCheckout();

    await tapKey(tester, 'when-later');
    Finder keyed(String prefix) => find.byWidgetPredicate(
      (w) => switch (w.key) {
        ValueKey<String>(:final value) => value.startsWith(prefix),
        _ => false,
      },
    );
    // The second day: its windows are far enough ahead to still be cancellable.
    await waitFor(tester, keyed('day-'));
    await tap(tester, keyed('day-').at(1));
    await tap(tester, keyed('window-'));
    await waitFor(tester, find.byKey(const Key('later-summary')));
    await customer.placeOrder();
    await waitFor(tester, find.text(s.orderPlacedTitle));
    expect(find.byKey(const Key('order-window')), findsOneWidget);

    final placed = await control.call('orders', {
      'phone': made['phone']! as String,
    });
    final order =
        (placed['orders']! as List<Object?>).last! as Map<String, Object?>;
    expect(order['status'], 'PLACED');
    // Accepted while on screen: the live connection shows it as scheduled.
    await control.call('laterAccepts', {'orderId': order['id']! as String});
    await waitFor(tester, find.textContaining('Scheduled for'));

    await tapKey(tester, 'cancel-order');
    await tapKey(tester, 'cancel-confirm');
    await waitFor(tester, find.text(s.orderStatus('CANCELLED')));
    final after = await control.call('orders', {
      'phone': made['phone']! as String,
    });
    expect(
      ((after['orders']! as List<Object?>).last!
          as Map<String, Object?>)['status'],
      'CANCELLED',
    );
  });
}
