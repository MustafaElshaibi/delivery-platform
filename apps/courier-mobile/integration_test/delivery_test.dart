// Journey 2, the courier's half: on duty, offered the order the customer app places while this
// one runs, then accept, pick up and deliver with the customer's code and the cash.
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:material_ui/material_ui.dart';

import '../../../packages/mobile-core/integration_support/harness.dart';
import 'app.dart';

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();
  final control = Control();

  journey('receive the offer for a real order and deliver it', (tester) async {
    final courier = await courierAccount(control, 'delivery');
    final storeName = (await control.call('seed'))['storeName']! as String;
    await launch(tester, store: MemoryTokenStore());
    await signIn(tester, courier.phone, courier.password);
    await tapKey(tester, 'duty-toggle');
    await waitFor(tester, find.byKey(const Key('waiting-offers')));
    await control.signal('courier-online');

    // The customer's app is built and then orders: that takes minutes.
    await waitFor(
      tester,
      find.byKey(const Key('offer-card')),
      timeout: const Duration(minutes: 9),
    );
    expect(find.text(storeName), findsOneWidget);
    expect(find.byKey(const Key('offer-cash')), findsOneWidget);
    await tapKey(tester, 'offer-accept');
    await waitFor(tester, find.text(s.job.statusAssigned));

    await tapKey(tester, 'delivery-next');
    await waitFor(tester, find.text(s.job.statusAtStore));
    await waitFor(tester, find.widgetWithText(FilledButton, s.job.pickedUp));
    await waitUntilGone(tester, find.byKey(const Key('waiting-ready')));
    await tapKey(tester, 'delivery-next');
    await waitFor(tester, find.text(s.job.statusPickedUp));
    await tapKey(tester, 'delivery-next');
    await waitFor(tester, find.text(s.job.statusEnRoute));

    final pin = await control.waitFor(tester, 'pin');
    await tapKey(tester, 'delivery-next');
    await type(tester, 'delivery-pin', pin);
    // The cash field already holds the amount due.
    await tapKey(tester, 'confirm-delivered');
    await waitFor(tester, find.text(s.job.deliveryDone));
    expect(find.byKey(const Key('delivery-card')), findsNothing);
  });
}
