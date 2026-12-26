import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:dp_customer/app.dart';
import 'package:dp_customer/core/l10n/app_strings.dart';
import 'package:dp_customer/core/location/location_source.dart';
import 'package:dp_customer/core/providers.dart';
import 'package:dp_customer/features/shop_providers.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

final ar = AppStrings.forLocale(const Locale('ar'));
final en = AppStrings.forLocale(const Locale('en'));

/// A location source that returns a fixed point, or fails with [problem].
class FixedLocation implements LocationSource {
  FixedLocation(this.point, {this.problem});

  final GeoPoint point;
  final LocationProblem? problem;
  int calls = 0;

  @override
  Future<GeoPoint> current() async {
    calls++;
    final p = problem;
    if (p != null) throw LocationUnavailable(p);
    return point;
  }

  /// Null: the customer has not allowed it, so hints about distance stay away.
  GeoPoint? allowed;

  @override
  Future<GeoPoint?> currentIfAllowed() async => allowed;
}

/// The scripted live connection of the last [launch].
late FakeRealtimeTransport realtime;

/// Builds the app on a fake API; real Dio, codecs, session layer, router and screens.
Future<FakeBackend> launch(
  WidgetTester tester, {
  FakeBackend? backend,
  TokenStore? store,
  Locale? locale = const Locale('ar'),
  LocationSource? location,
  List<Override> overrides = const [],
}) async {
  final fake = backend ?? FakeBackend(refreshDelay: Duration.zero);
  // A new customer by default: no saved address and an empty cart.
  fake.overrides
    ..putIfAbsent(
      '/api/v1/me/addresses',
      () =>
          (_) => reply(200, ok(<Object?>[])),
    )
    ..putIfAbsent(
      '/api/v1/me/notifications/unread-count',
      () =>
          (_) => reply(200, ok({'count': 0})),
    )
    ..putIfAbsent(
      '/api/v1/courier/nominations',
      () =>
          (_) => reply(200, ok(<Object?>[])),
    )
    ..putIfAbsent(
      '/api/v1/cart',
      () =>
          (_) => reply(200, ok({'storeId': null, 'items': <Object?>[]})),
    );
  realtime = FakeRealtimeTransport();
  final api = MobileApi.create(
    ApiConfig(baseUrl: Uri.parse('http://api.test'), app: ClientApp.customer),
    store: store ?? MemoryTokenStore(),
    adapter: fake,
  );
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        mobileApiProvider.overrideWithValue(api),
        // No socket in widget tests: the live connection is scripted.
        realtimeTransportProvider.overrideWithValue(realtime),
        locationSourceProvider.overrideWithValue(
          location ?? FixedLocation(const GeoPoint(12.7797, 45.0367)),
        ),
        ...overrides,
      ],
      child: CustomerApp(locale: locale),
    ),
  );
  await tester.runAsync(api.session.restore);
  await settle(tester);
  return fake;
}

/// A device that is already signed in (a session from an earlier run).
MemoryTokenStore signedInStore() =>
    MemoryTokenStore(heldSession(1, expiresAt: DateTime.utc(2100)));

/// Lets real asynchronous work (Dio, streams) finish, then draws the frames it caused.
/// pumpAndSettle cannot be used: progress indicators animate forever.
Future<void> settle(WidgetTester tester) async {
  for (var i = 0; i < 8; i++) {
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 5)),
    );
    await tester.pump(const Duration(milliseconds: 150));
  }
}

Future<void> tapText(WidgetTester tester, String text) async {
  await tester.tap(find.text(text));
  await settle(tester);
}

Future<void> tapKey(WidgetTester tester, String key) async {
  await tester.tap(find.byKey(Key(key)));
  await settle(tester);
}

/// Signs out the way a customer does: the account screen, its last item, the confirmation.
Future<void> signOut(WidgetTester tester) async {
  await tapKey(tester, 'open-account');
  await tester.ensureVisible(find.byKey(const Key('account-sign-out')));
  await tester.pump();
  await tapKey(tester, 'account-sign-out');
  await tapKey(tester, 'sign-out-confirm');
}

Map<String, Object?> body(RequestOptions r) =>
    jsonDecode(r.data as String) as Map<String, Object?>;

/// Requests to [path] (any method, or only [method]).
Iterable<RequestOptions> sent(FakeBackend b, String path, {String? method}) => b
    .requests
    .where((r) => r.path == path && (method == null || r.method == method));
