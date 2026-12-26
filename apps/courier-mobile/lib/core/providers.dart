import 'dart:async';

import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/push.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart' show Locale;

import '../features/authentication/data/auth_repository.dart';
import '../shared/widgets/phone_country.dart';

/// The branding the app starts with: the cached copy from the last launch, read in `main`
/// before the first frame, or the bundled Wassel identity (T-BRAND-003).
final initialBrandingProvider = Provider<Branding>((ref) => Branding.wassel);

/// Fetches the current branding; null in tests, so they make no branding request.
final brandingRepositoryProvider = Provider<BrandingRepository?>((ref) => null);

/// The platform identity the app shows (names, colours, logo). Starts from
/// [initialBrandingProvider] and asks the API once per launch; offline or a bad answer keeps it.
class BrandingState extends Notifier<Branding> {
  @override
  Branding build() {
    final repository = ref.watch(brandingRepositoryProvider);
    if (repository != null) unawaited(_refresh(repository));
    return ref.watch(initialBrandingProvider);
  }

  Future<void> _refresh(BrandingRepository repository) async {
    final fresh = await repository.refresh();
    if (fresh != null && ref.mounted) state = fresh;
  }
}

final brandingProvider = NotifierProvider<BrandingState, Branding>(
  BrandingState.new,
);

/// This app's name in the current language, from the branding.
String appNameOf(Branding branding, Locale locale) =>
    branding.appName(ClientApp.courier).of(locale.languageCode);

/// The API client and session of this app; provided once in `main` (or by a test).
final mobileApiProvider = Provider<MobileApi>(
  (ref) =>
      throw UnimplementedError('mobileApiProvider is overridden in main()'),
);

/// Push notifications; null when the build has no Firebase settings (T-MOBILE-013) and in
/// tests that do not ask for it.
final pushProvider = Provider<PushController?>((ref) => null);

/// The current session state, then every change. The router redirects on it.
final sessionStateProvider = StreamProvider<SessionState>(
  (ref) => ref.watch(mobileApiProvider).session.watch(),
);

final authRepositoryProvider = Provider<AuthRepository>(
  (ref) => AuthRepository(
    ref.watch(mobileApiProvider),
    () => ref.read(phoneCountryProvider).code,
  ),
);

/// The socket underneath the realtime client; replaced in tests.
final realtimeTransportProvider = Provider<RealtimeTransport>(
  (ref) => SocketIoTransport(),
);

/// The live connection (T-RT-001/002) while signed in, null otherwise. A new session gets a new
/// connection; signing out closes it. Events only say that something changed: screens refetch.
final realtimeProvider = Provider<LiveConnection?>((ref) {
  final session = ref.watch(sessionStateProvider).value;
  if (session is! SignedIn) return null;
  final api = ref.watch(mobileApiProvider);
  final client = LiveConnection(
    session: api.session,
    config: api.config,
    transport: ref.watch(realtimeTransportProvider),
  )..start();
  ref.onDispose(() => unawaited(client.dispose()));
  return client;
});

/// Every live message while signed in (nothing while signed out). Screens listen to it and
/// refetch what the message concerns.
final realtimeMessagesProvider = StreamProvider<RealtimeMessage>((ref) {
  final client = ref.watch(realtimeProvider);
  return client?.messages ?? const Stream.empty();
});

/// The live connection's status (offline while signed out); a return to live means "resync".
final realtimeStatusProvider = StreamProvider<RealtimeStatus>((ref) async* {
  final client = ref.watch(realtimeProvider);
  if (client == null) {
    yield RealtimeStatus.offline;
    return;
  }
  yield client.status;
  yield* client.statuses;
});
