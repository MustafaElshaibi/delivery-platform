import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'support/courier_api.dart';

/// T-RT-001/002 in the courier app: offers and delivery changes arrive over the live connection;
/// polling stays as the safety net and slows down while the connection is up.
void main() {
  Future<void> goLive(WidgetTester tester) async {
    await tester.runAsync(realtime.connect);
    await settle(tester);
  }

  testWidgets('signed in, the live connection opens with the access token', (
    tester,
  ) async {
    await launch(tester);
    await goLive(tester);

    expect(realtime.opens, 1);
    expect(realtime.path, '/api/v1/socket');
    expect(realtime.sentAuth.single, {'token': 'access-1'});
  });

  testWidgets(
    'an offer event fetches the offer at once, without waiting for a poll',
    (tester) async {
      final (_, api, _) = await launch(
        tester,
        before: (api) => api.availability = 'AVAILABLE',
      );
      await goLive(tester);
      expect(find.byKey(const Key('offer-card')), findsNothing);

      api.offering = true;
      realtime.emit('delivery.offer_created', {
        'offerId': '0f0f0f0f-0000-4000-8000-000000000001',
        'deliveryId': 'de1de1de-0000-4000-8000-000000000001',
      });
      await settle(tester);

      expect(find.byKey(const Key('offer-card')), findsOneWidget);
    },
  );

  testWidgets('a delivery change from elsewhere shows at once', (tester) async {
    final (_, api, _) = await launch(
      tester,
      before: (api) => api
        ..availability = 'AVAILABLE'
        ..deliveryStatus = 'ASSIGNED',
    );
    await goLive(tester);

    api.deliveryStatus = 'AT_STORE'; // support moved it
    realtime.emit('delivery.status_changed', {
      'deliveryId': 'de1de1de-0000-4000-8000-000000000001',
      'status': 'AT_STORE',
    });
    await settle(tester);

    expect(find.text(ar.job.statusAtStore), findsOneWidget);
  });

  testWidgets('a reconnect resyncs over REST', (tester) async {
    final (_, api, _) = await launch(
      tester,
      before: (api) => api.availability = 'AVAILABLE',
    );
    await goLive(tester);
    final before = api.jobLog.where((e) => e == 'GET delivery').length;

    realtime.drop();
    await goLive(tester);

    expect(
      api.jobLog.where((e) => e == 'GET delivery').length,
      greaterThan(before),
    );
  });

  testWidgets('while live, polling slows to every 15 s', (tester) async {
    final (_, api, _) = await launch(
      tester,
      before: (api) => api.availability = 'AVAILABLE',
      jobPoll: const Duration(seconds: 5),
    );
    await goLive(tester);
    final before = api.jobLog.length;

    await tester.pump(const Duration(seconds: 5));
    await settle(tester);
    expect(
      api.jobLog.length,
      before,
      reason: 'a 5 s poll is skipped while live',
    );

    await tester.pump(const Duration(seconds: 10));
    await settle(tester);
    expect(api.jobLog.length, greaterThan(before));
  });

  testWidgets('signing out closes the live connection', (tester) async {
    await launch(tester);
    await goLive(tester);

    await tapText(tester, ar.signOut);

    expect(realtime.closes, 1);
    expect(realtime.isOpen, isFalse);
  });
}
