// The courier's session journey.
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:material_ui/material_ui.dart';

import '../../../packages/mobile-core/integration_support/harness.dart';
import 'app.dart';

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();
  final control = Control();

  journey('a suspended courier is sent to sign-in and told why', (
    tester,
  ) async {
    final courier = await courierAccount(control, 'session');
    final store = MemoryTokenStore();
    await launch(tester, store: store);
    await signIn(tester, courier.phone, courier.password);
    await tapKey(tester, 'duty-toggle');
    await waitFor(tester, find.byKey(const Key('waiting-offers')));

    // D-022: a suspension ends the courier's sessions; the app finds out by itself.
    await control.call('suspendCourier', {'userId': courier.userId});

    await waitFor(tester, find.byKey(const Key('session-ended')));
    expect(find.byKey(const Key('phone')), findsOneWidget);
    expect(await store.read(), isNull);
  });
}
