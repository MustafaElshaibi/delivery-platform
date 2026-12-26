/// The Firebase settings of one build, from `--dart-define` (T-MOBILE-013, ADR-0051). Nothing is
/// committed. The Android build writes the same four values as the resources the Firebase SDK
/// reads when Android starts the process (`android/app/build.gradle.kts`).
class PushConfig {
  const PushConfig({
    required this.apiKey,
    required this.appId,
    required this.senderId,
    required this.projectId,
  });

  final String apiKey;

  /// Differs between the customer and the courier app.
  final String appId;
  final String senderId;
  final String projectId;

  /// Null unless all four are given: the app then behaves as if push did not exist.
  static PushConfig? from({
    required String apiKey,
    required String appId,
    required String senderId,
    required String projectId,
  }) => [apiKey, appId, senderId, projectId].any((v) => v.isEmpty)
      ? null
      : PushConfig(
          apiKey: apiKey,
          appId: appId,
          senderId: senderId,
          projectId: projectId,
        );

  static PushConfig? fromEnvironment() => from(
    apiKey: const String.fromEnvironment('FIREBASE_API_KEY'),
    appId: const String.fromEnvironment('FIREBASE_APP_ID'),
    senderId: const String.fromEnvironment('FIREBASE_SENDER_ID'),
    projectId: const String.fromEnvironment('FIREBASE_PROJECT_ID'),
  );
}
