import 'package:dp_mobile_core/dp_mobile_core.dart';

abstract final class Routes {
  static const splash = '/splash';
  static const signIn = '/sign-in';
  static const register = '/register';
  static const resetPassword = '/reset-password';
  static const verifyPhone = '/verify-phone';
  static const home = '/home';

  /// Reachable while signed out.
  static const public = {signIn, register, resetPassword};
}

/// What the app knows about the signed-in account.
enum ProfileStatus {
  /// Not signed in, or not requested yet.
  none,
  loading,

  /// The profile could not be loaded (offline, server error); splash offers a retry.
  failed,

  /// Signed in, phone not verified yet.
  unverified,
  ready,
}

/// Where the router sends the user, or null to stay. A pure function, so every combination is
/// tested as a table. Every target returns null for itself, so a redirect never loops.
///
/// The whole app waits for a verified phone. D-021 requires it only for ordering; this shell
/// gates everything until browsing (T-MOBILE-003) decides whether to relax it.
String? gate({
  required SessionState session,
  required ProfileStatus profile,
  required String location,
}) {
  String? go(String target) => location == target ? null : target;

  switch (session) {
    case SessionRestoring():
      return go(Routes.splash);
    case SignedOut():
      return Routes.public.contains(location) ? null : Routes.signIn;
    case SignedIn():
      switch (profile) {
        case ProfileStatus.none:
        case ProfileStatus.loading:
        case ProfileStatus.failed:
          return go(Routes.splash);
        case ProfileStatus.unverified:
          return go(Routes.verifyPhone);
        case ProfileStatus.ready:
          final waiting =
              Routes.public.contains(location) ||
              location == Routes.splash ||
              location == Routes.verifyPhone;
          return waiting ? Routes.home : null;
      }
  }
}
