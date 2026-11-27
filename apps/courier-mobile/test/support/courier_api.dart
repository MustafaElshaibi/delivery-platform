import 'dart:convert';

import 'package:dp_courier/app.dart';
import 'package:dp_courier/core/l10n/app_strings.dart';
import 'package:dp_courier/core/location/location_source.dart';
import 'package:dp_courier/core/providers.dart';
import 'package:dp_courier/features/work/duty_controller.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/testing.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

final ar = AppStrings.forLocale(const Locale('ar'));
final en = AppStrings.forLocale(const Locale('en'));

/// A scripted courier API with the server rules the app relies on: only an APPROVED courier
/// goes AVAILABLE; positions are accepted only while AVAILABLE (`COURIER_NOT_ON_DUTY`).
/// [log] records the calls in order ("location", "PUT true", "POST location", ...).
class CourierApi {
  CourierApi(
    this.backend, {
    this.status = 'APPROVED',
    this.availability = 'OFFLINE',
  }) {
    final o = backend.overrides;
    o['/api/v1/auth/login'] = (_) => loginRefusal == null
        ? reply(200, ok(tokens(1)))
        : reply(403, failure(loginRefusal!));
    o['/api/v1/courier/me'] = (_) {
      log.add('GET me');
      return reply(200, ok(courier()));
    };
    o['/api/v1/courier/me/availability'] = (r) {
      final available =
          (jsonDecode(r.data as String) as Map)['available'] == true;
      log.add('PUT $available');
      if (available && status != 'APPROVED') {
        return reply(403, failure('COURIER_NOT_APPROVED'));
      }
      availability = available ? 'AVAILABLE' : 'OFFLINE';
      return reply(200, ok(courier()));
    };
    o['/api/v1/courier/me/location'] = (r) {
      log.add('POST location');
      if (availability != 'AVAILABLE') {
        return reply(409, failure('COURIER_NOT_ON_DUTY'));
      }
      positions.add(jsonDecode(r.data as String) as Map<String, Object?>);
      return reply(200, ok({'accepted': true, 'flag': null}));
    };
  }

  final FakeBackend backend;
  String status;
  String availability;
  String? loginRefusal;
  final log = <String>[];
  final positions = <Map<String, Object?>>[];

  int get locationPosts => log.where((e) => e == 'POST location').length;

  Map<String, Object?> courier() => {
    'userId': '9a0e5f3c-1b2d-4c3e-8f40-000000000001',
    'displayName': 'Saleh',
    'phone': '+967771234567',
    'cityId': '5b5b5b5b-1111-4111-8111-000000000001',
    'status': status,
    'availability': availability,
    'vehicleType': 'MOTORCYCLE',
    'statusReason': null,
    'decidedAt': '2026-11-27T09:00:00.000Z',
    'location': null,
    'createdAt': '2026-11-26T09:00:00.000Z',
  };
}

/// A device location that logs each read and can be switched to fail.
class ScriptedLocation implements LocationSource {
  ScriptedLocation(this.log);

  final List<String> log;
  LocationProblem? problem;

  @override
  Future<LocationFix> current() async {
    log.add('location');
    final p = problem;
    if (p != null) throw LocationUnavailable(p);
    return LocationFix(12.7797, 45.0367, DateTime.now().toUtc());
  }
}

const interval = Duration(seconds: 15);

Future<(FakeBackend, CourierApi, ScriptedLocation)> launch(
  WidgetTester tester, {
  bool signedIn = true,
  Locale? locale = const Locale('ar'),
  void Function(CourierApi api)? before,
}) async {
  final backend = FakeBackend(refreshDelay: Duration.zero);
  final api = CourierApi(backend);
  before?.call(api);
  final location = ScriptedLocation(api.log);
  final mobile = MobileApi.create(
    ApiConfig(baseUrl: Uri.parse('http://api.test'), app: ClientApp.courier),
    store: signedIn
        ? MemoryTokenStore(heldSession(1, expiresAt: DateTime.utc(2100)))
        : MemoryTokenStore(),
    adapter: backend,
  );
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        mobileApiProvider.overrideWithValue(mobile),
        locationSourceProvider.overrideWithValue(location),
        reportIntervalProvider.overrideWithValue(interval),
      ],
      child: CourierApp(locale: locale),
    ),
  );
  await tester.runAsync(mobile.session.restore);
  await settle(tester);
  return (backend, api, location);
}

/// Lets real asynchronous work (Dio) finish and draws the frames it caused. Fake time advances
/// 1.2 s, well under the report interval.
Future<void> settle(WidgetTester tester) async {
  for (var i = 0; i < 8; i++) {
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 5)),
    );
    await tester.pump(const Duration(milliseconds: 150));
  }
}

/// Advances fake time by one report interval and lets the send complete.
Future<void> nextTick(WidgetTester tester) async {
  await tester.pump(interval);
  await settle(tester);
}

Future<void> tapText(WidgetTester tester, String text) async {
  await tester.tap(find.text(text));
  await settle(tester);
}
