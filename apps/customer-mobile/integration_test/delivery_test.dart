// Journey 1 and the customer's half of journey 2: a new customer orders for cash and follows the
// order, live, until the courier app (running at the same time) has delivered it.
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:material_ui/material_ui.dart';

import '../../../packages/mobile-core/integration_support/harness.dart';
import 'app.dart';

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();
  final control = Control();

  journey('register, order for cash and follow it to delivered', (
    tester,
  ) async {
    final shop = await Shop.load(control);
    final customer = Customer(tester);
    final s = customer.s;
    final phone = (await control.call('newPhone'))['phone']! as String;

    await customer.launch();
    await customer.register(control, phone);
    await customer.addAddress();
    await customer.fillCart(shop);
    await customer.openCheckout();
    await customer.placeOrder();
    await waitFor(tester, find.text(s.orderPlacedTitle));
    expect(find.text('1 × ${shop.productName}'), findsOneWidget);

    final orders = (await control.call('orders', {'phone': phone}))['orders']!;
    expect(orders, hasLength(1));
    final orderId = (orders as List<Object?>).single! as Map<String, Object?>;
    await control.call('merchant', {'orderId': orderId['id']! as String});

    // Nothing is tapped or pulled from here to the code: the live connection does it.
    await waitFor(
      tester,
      find.byKey(const Key('pin-show')),
      timeout: const Duration(minutes: 2),
    );
    await tapKey(tester, 'pin-show');
    final shown = find.byKey(const Key('delivery-pin'));
    await waitFor(tester, shown);
    await control.signal('pin', tester.widget<Text>(shown).data!);

    await waitFor(
      tester,
      find.text(s.orderStatus('DELIVERED')),
      timeout: const Duration(minutes: 2),
    );
  });
}
