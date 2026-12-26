import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';

import 'push_config.dart';
import 'push_messaging.dart';

/// Firebase Cloud Messaging, started from [PushConfig] rather than a committed file.
///
/// It uses the registration-token calls, which firebase_messaging 17 marks deprecated in favour
/// of installation ids: the server registers and sends to tokens (ADR-0051).
class FirebasePushMessaging implements PushMessaging {
  FirebasePushMessaging._();

  static Future<FirebasePushMessaging> start(PushConfig config) async {
    await Firebase.initializeApp(
      options: FirebaseOptions(
        apiKey: config.apiKey,
        appId: config.appId,
        messagingSenderId: config.senderId,
        projectId: config.projectId,
      ),
    );
    return FirebasePushMessaging._();
  }

  FirebaseMessaging get _messaging => FirebaseMessaging.instance;

  @override
  // ignore: deprecated_member_use
  Future<String?> getToken() => _messaging.getToken();

  @override
  // ignore: deprecated_member_use
  Future<void> deleteToken() => _messaging.deleteToken();

  @override
  Future<bool> requestPermission() async {
    final settings = await _messaging.requestPermission();
    return settings.authorizationStatus == AuthorizationStatus.authorized;
  }

  @override
  // ignore: deprecated_member_use
  Stream<String> get tokenRefreshes => _messaging.onTokenRefresh;

  @override
  Stream<Map<String, Object?>> get foreground =>
      FirebaseMessaging.onMessage.map((m) => m.data);

  @override
  Stream<Map<String, Object?>> get opened =>
      FirebaseMessaging.onMessageOpenedApp.map((m) => m.data);

  @override
  Future<Map<String, Object?>?> initialMessage() async =>
      (await _messaging.getInitialMessage())?.data;
}
