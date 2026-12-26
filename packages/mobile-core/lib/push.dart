/// Push notifications of the customer and courier apps (T-MOBILE-013, ADR-0051).
library;

import 'package:flutter/foundation.dart';

import 'src/networking/mobile_api.dart';
import 'src/push/firebase_push_messaging.dart';
import 'src/push/local_notices.dart';
import 'src/push/push_config.dart';
import 'src/push/push_controller.dart';

export 'src/push/local_notices.dart';
export 'src/push/push_config.dart';
export 'src/push/push_controller.dart';
export 'src/push/push_data.dart';
export 'src/push/push_messaging.dart';

/// Push for this build, or null when it has no Firebase settings, is not Android (there is no
/// iOS app in the Firebase project yet) or Firebase will not start. Null means: exactly the app
/// without push.
Future<PushController?> createPush({
  required MobileApi api,
  required String app,
  required String Function() languageCode,
  bool offers = false,
}) async {
  final config = PushConfig.fromEnvironment();
  if (config == null || defaultTargetPlatform != TargetPlatform.android) {
    return null;
  }
  try {
    return PushController(
      messaging: await FirebasePushMessaging.start(config),
      api: api,
      stores: PushStores.secure(app),
      notices: LocalNotices.instance,
      languageCode: languageCode,
      offers: offers,
    );
  } on Object catch (error) {
    debugPrint('Push is off: ${error.runtimeType}');
    return null;
  }
}
