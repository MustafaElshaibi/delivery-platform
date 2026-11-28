import 'dart:async';

import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../features/authentication/data/auth_repository.dart';

/// The API client and session of this app; provided once in `main` (or by a test).
final mobileApiProvider = Provider<MobileApi>(
  (ref) =>
      throw UnimplementedError('mobileApiProvider is overridden in main()'),
);

/// The current session state, then every change. The router redirects on it.
final sessionStateProvider = StreamProvider<SessionState>(
  (ref) => ref.watch(mobileApiProvider).session.watch(),
);

final authRepositoryProvider = Provider<AuthRepository>(
  (ref) => AuthRepository(ref.watch(mobileApiProvider)),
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
