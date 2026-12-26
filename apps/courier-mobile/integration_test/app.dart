// The courier app as `main` builds it, with only the device plugins replaced (no GPS, camera,
// keystore, notifications or dialler on the Linux desktop the journeys run on).
import 'dart:async';
import 'dart:typed_data';

import 'package:dp_courier/app.dart';
import 'package:dp_courier/core/l10n/app_strings.dart';
import 'package:dp_courier/core/location/duty_keep_alive.dart';
import 'package:dp_courier/core/location/location_source.dart';
import 'package:dp_courier/core/providers.dart';
import 'package:dp_courier/features/evidence/evidence_controller.dart';
import 'package:dp_courier/features/evidence/photo_picker.dart';
import 'package:dp_courier/features/jobs/external_apps.dart';
import 'package:dp_courier/features/jobs/offer_alerts.dart';
import 'package:dp_courier/features/work/duty_controller.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import '../../../packages/mobile-core/integration_support/harness.dart';

/// About 100 m from the seeded store.
class _FixedLocation implements LocationSource {
  @override
  Future<LocationFix> current() async =>
      LocationFix(12.7807, 45.0367, DateTime.now().toUtc());
}

class _NoKeepAlive implements DutyKeepAlive {
  @override
  bool get active => false;

  @override
  LocationFix? get latest => null;

  @override
  Future<void> start({
    required String title,
    required String text,
    required String channelName,
  }) async {}

  @override
  Future<void> stop() async {}
}

class _SilentAlerts implements OfferAlerts {
  @override
  Future<bool> requestPermission() async => true;

  @override
  Future<void> showOffer({
    required String offerId,
    required String title,
    required String body,
  }) async {}

  @override
  Future<void> showPushedOffer({
    required String offerId,
    required String title,
    required String body,
    required Duration lifetime,
  }) async {}

  @override
  Future<void> clearOffer() async {}
}

class _NoCamera implements PhotoPicker {
  @override
  Future<Uint8List?> pick(PhotoSource source) async => null;

  @override
  Future<Uint8List?> retrieveLost() async => null;
}

class _MemoryBrandingStore implements BrandingStore {
  String? _json;

  @override
  Future<String?> read() async => _json;

  @override
  Future<void> write(String json) async => _json = json;
}

final s = AppStrings.forLocale(const Locale('en'));

/// A courier the runner registered and Operations approved.
Future<({String userId, String phone, String password})> courierAccount(
  Control control,
  String name,
) async {
  final couriers =
      (await control.call('seed'))['couriers']! as Map<String, Object?>;
  final one = couriers[name]! as Map<String, Object?>;
  return (
    userId: one['userId']! as String,
    phone: one['phone']! as String,
    password: one['password']! as String,
  );
}

Future<void> launch(WidgetTester tester, {required TokenStore store}) async {
  final api = MobileApi.create(
    ApiConfig.fromEnvironment(ClientApp.courier),
    store: store,
  );
  unawaited(api.session.restore());
  await tester.pumpWidget(
    underTest(
      ProviderScope(
        overrides: [
          mobileApiProvider.overrideWithValue(api),
          brandingRepositoryProvider.overrideWithValue(
            BrandingRepository(http: api.http, store: _MemoryBrandingStore()),
          ),
          locationSourceProvider.overrideWithValue(_FixedLocation()),
          dutyKeepAliveProvider.overrideWithValue(_NoKeepAlive()),
          offerAlertsProvider.overrideWithValue(_SilentAlerts()),
          photoPickerProvider.overrideWithValue(_NoCamera()),
          evidenceStoreProvider.overrideWithValue(MemoryValueStore()),
          externalLauncherProvider.overrideWithValue((_) async => true),
        ],
        child: const CourierApp(locale: Locale('en')),
      ),
    ),
  );
}

Future<void> signIn(WidgetTester tester, String phone, String password) async {
  await type(tester, 'phone', phone);
  await type(tester, 'password', password);
  await tap(tester, find.widgetWithText(FilledButton, s.signIn));
  await waitFor(tester, find.byKey(const Key('duty-toggle')));
}
