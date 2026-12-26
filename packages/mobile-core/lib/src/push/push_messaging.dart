/// The provider behind push, as the app uses it. Tests substitute it.
abstract interface class PushMessaging {
  Future<String?> getToken();

  /// Makes the current token useless at the provider.
  Future<void> deleteToken();

  /// Asks to show notifications (Android 13+). Returns whether allowed.
  Future<bool> requestPermission();

  Stream<String> get tokenRefreshes;

  /// Data of messages that arrive while the app is in front.
  Stream<Map<String, Object?>> get foreground;

  /// Data of a system notification tapped while the app was in the background.
  Stream<Map<String, Object?>> get opened;

  /// Data of the system notification whose tap started the app.
  Future<Map<String, Object?>?> initialMessage();
}
