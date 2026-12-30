import 'package:dp_mobile_core/dp_mobile_core.dart';

abstract final class Routes {
  static const splash = '/splash';
  static const signIn = '/sign-in';

  /// The second sign-in step (T-AUTH-022).
  static const secondFactor = '/second-factor';
  static const resetPassword = '/reset-password';
  static const work = '/work';
  static const earnings = '/earnings';
  static const account = '/account';
  static const statements = '/earnings/statements';
  static const notifications = '/notifications';
  static const nominations = '/nominations';
  static const claims = '/claims';

  /// The courier's cash (T-SETTLEMENT-009).
  static const cash = '/cash';

  /// Messages with the customer of the current delivery (T-DELIVERY-015).
  static String chat(String deliveryId) => '/deliveries/$deliveryId/messages';

  /// Support tickets (T-SUPPORT-002).
  static const support = '/support';

  /// Password and signed-in devices (T-SEC-007).
  static const profile = '/profile';
  static const security = '/security';

  static String ticket(String ticketId) => '$support/$ticketId';
  static String newTicket({String? orderId}) =>
      orderId == null ? '$support/new' : '$support/new?orderId=$orderId';

  /// Reachable while signed out.
  static const public = {signIn, resetPassword};
}

/// Where the router sends the courier, or null to stay. A pure function, tested as a table;
/// every target returns null for itself, so a redirect never loops.
///
/// [dutyLoaded]: the courier profile (`GET /courier/me`) has loaded. While it loads, or when it
/// failed (splash offers a retry), the courier waits on splash.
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
    case SecondFactorRequired():
      return go(Routes.secondFactor);
    case SignedIn():
      if (!dutyLoaded) return go(Routes.splash);
      final entering =
          Routes.public.contains(location) ||
          location == Routes.splash ||
          location == Routes.secondFactor;
      return entering ? Routes.work : null;
  }
}
