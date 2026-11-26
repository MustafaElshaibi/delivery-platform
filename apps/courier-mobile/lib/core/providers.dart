import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

/// The API client and session of this app; provided once in `main` (or by a test).
final mobileApiProvider = Provider<MobileApi>(
  (ref) =>
      throw UnimplementedError('mobileApiProvider is overridden in main()'),
);

/// The current session state, then every change. Routing redirects on it (T-MOBILE-002).
final sessionStateProvider = StreamProvider<SessionState>((ref) async* {
  final session = ref.watch(mobileApiProvider).session;
  yield session.state;
  yield* session.changes;
});
