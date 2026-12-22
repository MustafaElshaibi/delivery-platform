import 'package:dp_mobile_core/dp_mobile_core.dart';

abstract final class Routes {
  static const splash = '/splash';
  static const signIn = '/sign-in';
  static const resetPassword = '/reset-password';
  static const work = '/work';
  static const earnings = '/earnings';
  static const statements = '/earnings/statements';
  static const notifications = '/notifications';

  /// Store nominations: open to any signed-in person, with or without a courier profile.
  static const nominations = '/nominations';

  /// Reachable while signed out.
  static const public = {signIn, resetPassword};
}

/// Where the router sends the courier, or null to stay. A pure function, tested as a table;
/// every target returns null for itself, so a redirect never loops.
///
/// [dutyLoaded]: the courier profile (`GET /courier/me`) has loaded. While it loads, or when it
/// failed (splash offers a retry), the courier waits on splash; nominations stay reachable.
String? gate({
  required SessionState session,
  required bool dutyLoaded,
  required String location,
}) {
  String? go(String target) => location == target ? null : target;
  switch (session) {
    case SessionRestoring():
      return go(Routes.splash);
    case SignedOut():
      return Routes.public.contains(location) ? null : Routes.signIn;
    case SignedIn():
      if (location == Routes.nominations) return null;
      if (!dutyLoaded) return go(Routes.splash);
      final entering =
          Routes.public.contains(location) || location == Routes.splash;
      return entering ? Routes.work : null;
  }
}
