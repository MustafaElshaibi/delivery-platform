import 'package:dp_mobile_core/dp_mobile_core.dart';

abstract final class Routes {
  static const splash = '/splash';
  static const signIn = '/sign-in';

  /// The second sign-in step (T-AUTH-022).
  static const secondFactor = '/second-factor';
  static const register = '/register';
  static const resetPassword = '/reset-password';
  static const verifyPhone = '/verify-phone';
  static const home = '/home';
  static const addresses = '/addresses';
  static const newAddress = '/addresses/new';
  static const cart = '/cart';
  static const checkout = '/checkout';
  static const search = '/search';
  static const orders = '/orders';
  static const notifications = '/notifications';

  /// Favourite stores (T-MOBILE-011).
  static const favourites = '/favourites';

  /// Store courier nominations (T-DELIVERY-011).
  static const nominations = '/nominations';

  /// The account area, support tickets (T-SUPPORT-002) and the courier application
  /// (T-MOBILE-008).
  static const account = '/account';

  /// Password and signed-in devices (T-SEC-007).
  static const profile = '/account/profile';
  static const security = '/account/security';
  static const support = '/support';
  static const courierApplication = '/courier-application';

  /// "Add your store" (T-MERCHANT-009).
  static const merchantApplication = '/merchant-application';

  static String ticket(String ticketId) => '$support/$ticketId';
  static String newTicket({String? orderId}) =>
      orderId == null ? '$support/new' : '$support/new?orderId=$orderId';

  static String store(String storeId) => '/stores/$storeId';

  /// A store with its menu already searched.
  static String storeSearch(String storeId, String query) =>
      '${store(storeId)}?q=${Uri.encodeQueryComponent(query)}';

  /// A store page with one product opened.
  static String storeProduct(String storeId, String productId) =>
      '${store(storeId)}?product=${Uri.encodeQueryComponent(productId)}';

  /// The stores of one kind (T-MOBILE-010).
  static String kind(String code) => '/kinds/${Uri.encodeComponent(code)}';
  static String order(String orderId) => '/orders/$orderId';
  static String orderChat(String orderId) => '/orders/$orderId/messages';
  static String receipt(String orderId) => '/orders/$orderId/receipt';

  /// Reachable while signed out.
  static const public = {signIn, register, resetPassword};

  /// Where verification may return to (`/verify-phone?next=...`); anything else goes home, so a
  /// link can never send a user to an arbitrary place.
  static const afterVerify = {
    home,
    checkout,
    courierApplication,
    merchantApplication,
  };

  /// The verify screen, returning to [next] once the phone is confirmed.
  static String verifyThen(String next) =>
      '$verifyPhone?next=${Uri.encodeQueryComponent(next)}';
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
/// A signed-in customer may browse and fill a cart before confirming the phone (owner decision,
/// session 20). D-021 requires a verified phone only to place an order: checkout sends the user
/// to verification and the server refuses an order with `PHONE_NOT_VERIFIED`.
///
/// - [codePending]: a code was just sent for this session (registration), so the user sees the
///   verify screen first and may choose "Later".
/// - [next]: where a confirmed phone returns to (only [Routes.afterVerify]).
String? gate({
  required SessionState session,
  required ProfileStatus profile,
  required String location,
  bool codePending = false,
  String? next,
}) {
  String? go(String target) => location == target ? null : target;
  final entering =
      Routes.public.contains(location) ||
      location == Routes.splash ||
      location == Routes.secondFactor;

  switch (session) {
    case SessionRestoring():
      return go(Routes.splash);
    case SignedOut():
      return Routes.public.contains(location) ? null : Routes.signIn;
    case SecondFactorRequired():
      return go(Routes.secondFactor);
    case SignedIn():
      switch (profile) {
        case ProfileStatus.none:
        case ProfileStatus.loading:
        case ProfileStatus.failed:
          return go(Routes.splash);
        case ProfileStatus.unverified:
          if (!entering) return null;
          return codePending ? Routes.verifyPhone : Routes.home;
        case ProfileStatus.ready:
          if (location == Routes.verifyPhone) {
            return Routes.afterVerify.contains(next) ? next : Routes.home;
          }
          return entering ? Routes.home : null;
      }
  }
}
