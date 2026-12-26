import 'dart:async';

import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/push.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart' show PlatformDispatcher;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import 'app.dart';
import 'core/providers.dart';
import 'features/jobs/offer_push.dart';

/// Run with `flutter run --dart-define=API_BASE_URL=http://10.0.2.2:3000` (Android emulator)
/// or an HTTPS origin. Release builds refuse to start without an HTTPS API_BASE_URL.
Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final api = MobileApi.create(ApiConfig.fromEnvironment(ClientApp.courier));
  unawaited(api.session.restore());
  // Start with the last branding this device saw (or Wassel), then ask the API (T-BRAND-003).
  final branding = BrandingRepository(
    http: api.http,
    store: SecureBrandingStore(ClientApp.courier),
  );
  final cached = await branding.cached();
  // Null without Firebase settings: the app then behaves as if push did not exist.
  final push = await createPush(
    api: api,
    app: 'courier',
    offers: true,
    languageCode: () => PlatformDispatcher.instance.locale.languageCode,
  );
  if (push != null) {
    FirebaseMessaging.onBackgroundMessage(offerPushInBackground);
    unawaited(push.start());
  }
  runApp(
    ProviderScope(
      overrides: [
        mobileApiProvider.overrideWithValue(api),
        initialBrandingProvider.overrideWithValue(cached),
        brandingRepositoryProvider.overrideWithValue(branding),
        pushProvider.overrideWithValue(push),
      ],
      child: const CourierApp(),
    ),
  );
}
