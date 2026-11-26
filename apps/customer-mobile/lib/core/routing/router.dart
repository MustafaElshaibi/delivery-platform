import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../features/authentication/presentation/register_screen.dart';
import '../../features/authentication/presentation/reset_password_screen.dart';
import '../../features/authentication/presentation/sign_in_screen.dart';
import '../../features/authentication/presentation/verify_phone_screen.dart';
import '../../features/home/home_screen.dart';
import '../../shared/widgets/splash_screen.dart';
import '../providers.dart';
import 'gate.dart';

/// One router for the app's lifetime. It reads the session and profile on each redirect and is
/// refreshed when either changes, so the navigation stack survives session updates.
final routerProvider = Provider<GoRouter>((ref) {
  final refresh = ValueNotifier<int>(0);
  ref.listen(sessionStateProvider, (_, _) => refresh.value++);
  ref.listen(profileProvider, (_, _) => refresh.value++);
  ref.listen(currentChallengeProvider, (_, _) => refresh.value++);

  final router = GoRouter(
    initialLocation: Routes.splash,
    refreshListenable: refresh,
    redirect: (context, state) => gate(
      session: ref.read(sessionStateProvider).value ?? const SessionRestoring(),
      profile: profileStatusOf(ref.read(profileProvider)),
      location: state.matchedLocation,
      codePending: ref.read(currentChallengeProvider) != null,
      next: state.uri.queryParameters['next'],
    ),
    routes: [
      GoRoute(path: Routes.splash, builder: (_, _) => const SplashScreen()),
      GoRoute(path: Routes.signIn, builder: (_, _) => const SignInScreen()),
      GoRoute(path: Routes.register, builder: (_, _) => const RegisterScreen()),
      GoRoute(
        path: Routes.resetPassword,
        builder: (_, _) => const ResetPasswordScreen(),
      ),
      GoRoute(
        path: Routes.verifyPhone,
        builder: (_, _) => const VerifyPhoneScreen(),
      ),
      GoRoute(path: Routes.home, builder: (_, _) => const HomeScreen()),
    ],
  );
  ref.onDispose(() {
    router.dispose();
    refresh.dispose();
  });
  return router;
});
