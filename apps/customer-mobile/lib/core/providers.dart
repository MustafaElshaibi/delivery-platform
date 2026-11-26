import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../features/authentication/data/auth_repository.dart';
import 'routing/gate.dart';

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

/// The signed-in account (`GET /me`), or null when signed out. Not retried automatically: the
/// splash screen offers a retry, so an offline start does not hammer the API.
final profileProvider = FutureProvider<MeDto?>((ref) async {
  final session = ref.watch(sessionStateProvider).value;
  if (session is! SignedIn) return null;
  final api = ref.watch(mobileApiProvider);
  return (await callApi(() => api.api.me.meProfile())).data;
}, retry: (_, _) => null);

ProfileStatus profileStatusOf(AsyncValue<MeDto?> profile) {
  if (profile.isLoading) return ProfileStatus.loading;
  if (profile.hasError) return ProfileStatus.failed;
  final me = profile.value;
  if (me == null) return ProfileStatus.none;
  return me.phoneVerified ? ProfileStatus.ready : ProfileStatus.unverified;
}

/// The phone verification the server started at registration, so the verify screen does not
/// ask for a second code (the server would refuse it as too soon).
class PendingChallenge extends Notifier<String?> {
  @override
  String? build() => null;

  void set(String? challengeId) => state = challengeId;
}

final pendingChallengeProvider = NotifierProvider<PendingChallenge, String?>(
  PendingChallenge.new,
);
