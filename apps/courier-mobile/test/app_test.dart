import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:dp_courier/app.dart';
import 'package:dp_courier/core/providers.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

class _NoNetwork implements HttpClientAdapter {
  @override
  Future<ResponseBody> fetch(
    RequestOptions o,
    Stream<Uint8List>? s,
    Future<void>? c,
  ) => throw StateError('no network in widget tests');

  @override
  void close({bool force = false}) {}
}

void main() {
  testWidgets('shows the session state once stored credentials are read', (
    tester,
  ) async {
    final api = MobileApi.create(
      ApiConfig(baseUrl: Uri.parse('http://api.test'), app: ClientApp.courier),
      store: MemoryTokenStore(),
      adapter: _NoNetwork(),
    );
    await tester.pumpWidget(
      ProviderScope(
        overrides: [mobileApiProvider.overrideWithValue(api)],
        child: const CourierApp(),
      ),
    );
    expect(find.text('Courier app'), findsOneWidget);

    await tester.runAsync(api.session.restore);
    await tester.pump();

    expect(find.text('Signed out'), findsOneWidget);
  });
}
