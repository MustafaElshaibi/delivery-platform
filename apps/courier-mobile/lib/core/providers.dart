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
