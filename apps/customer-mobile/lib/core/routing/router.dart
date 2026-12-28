import 'dart:async';

import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../features/account/security_page.dart';
import '../../features/authentication/presentation/register_screen.dart';
import '../../features/authentication/presentation/reset_password_screen.dart';
import '../../features/authentication/presentation/second_factor_page.dart';
import '../../features/authentication/presentation/sign_in_screen.dart';
import '../../features/authentication/presentation/verify_phone_screen.dart';
import '../../features/account/account_screen.dart';
import '../../features/addresses/address_screens.dart';
import '../../features/cart/cart_screen.dart';
import '../../features/checkout/checkout_screen.dart';
import '../../features/courier_application/courier_application_screen.dart';
import '../../features/favourites/favourites_screen.dart';
import '../../features/home/home_screen.dart';
import '../../features/merchant_application/merchant_application_screen.dart';
import '../../features/nominations/nominations_screen.dart';
import '../../features/notifications/notifications_screen.dart';
import '../../features/orders/order_courier.dart';
import '../../features/orders/order_screens.dart';
import '../../features/orders/receipt_screen.dart';
import '../../features/search/search_screen.dart';
import '../../features/search/recent_searches.dart';
import '../../features/stores/kind_stores_screen.dart';
import '../../features/stores/store_screen.dart';
import '../../features/support/support_pages.dart';
import '../../shared/widgets/app_shell.dart';
import '../../shared/widgets/splash_screen.dart';
import '../providers.dart';
import 'gate.dart';
import 'push_routing.dart';

/// One router for the app's lifetime. It reads the session and profile on each redirect and is
/// refreshed when either changes, so the navigation stack survives session updates.
final routerProvider = Provider<GoRouter>((ref) {
  final refresh = ValueNotifier<int>(0);
  ref.listen(sessionStateProvider, (_, next) {
    // However the session ended, what was typed in it does not stay on the device (ASVS 14.3.1).
    if (next.value is SignedOut) {
      unawaited(ref.read(recentSearchStoreProvider).write(null));
    }
    refresh.value++;
  });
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
      GoRoute(
        path: Routes.secondFactor,
        builder: (_, _) => const SecondFactorPage(),
      ),
      GoRoute(path: Routes.register, builder: (_, _) => const RegisterScreen()),
      GoRoute(
        path: Routes.resetPassword,
        builder: (_, _) => const ResetPasswordScreen(),
      ),
      GoRoute(
        path: Routes.verifyPhone,
        builder: (_, _) => const VerifyPhoneScreen(),
      ),
      // The bottom bar. Each tab keeps its own place while another one is open.
      StatefulShellRoute.indexedStack(
        builder: (_, _, shell) => AppShell(shell: shell),
        branches: [
          StatefulShellBranch(
            routes: [
              GoRoute(path: Routes.home, builder: (_, _) => const HomeScreen()),
            ],
          ),
          StatefulShellBranch(
            routes: [
              GoRoute(
                path: Routes.search,
                builder: (_, _) => const SearchScreen(),
              ),
            ],
          ),
          StatefulShellBranch(
            routes: [
              GoRoute(
                path: Routes.orders,
                builder: (_, _) => const OrdersScreen(),
              ),
            ],
          ),
          StatefulShellBranch(
            routes: [
              GoRoute(
                path: Routes.account,
                builder: (_, _) => const AccountScreen(),
              ),
            ],
          ),
        ],
      ),
      GoRoute(
        path: Routes.addresses,
        builder: (_, _) => const AddressesScreen(),
      ),
      GoRoute(
        path: Routes.newAddress,
        builder: (_, _) => const NewAddressScreen(),
      ),
      GoRoute(
        path: '/stores/:storeId',
        builder: (_, state) => StoreScreen(
          storeId: state.pathParameters['storeId']!,
          query: state.uri.queryParameters['q'],
          productId: state.uri.queryParameters['product'],
        ),
      ),
      GoRoute(
        path: '/kinds/:kind',
        builder: (_, state) =>
            KindStoresScreen(kind: state.pathParameters['kind']!),
      ),
      GoRoute(path: Routes.cart, builder: (_, _) => const CartScreen()),
      GoRoute(
        path: Routes.favourites,
        builder: (_, _) => const FavouritesScreen(),
      ),
      GoRoute(path: Routes.checkout, builder: (_, _) => const CheckoutScreen()),
      GoRoute(
        path: Routes.notifications,
        builder: (_, _) => const NotificationsScreen(),
      ),
      GoRoute(
        path: Routes.nominations,
        builder: (_, _) => const NominationsScreen(),
      ),
      GoRoute(
        path: Routes.merchantApplication,
        builder: (_, _) => const MerchantApplicationScreen(),
      ),
      GoRoute(
        path: Routes.courierApplication,
        builder: (_, _) => const CourierApplicationScreen(),
      ),
      GoRoute(path: Routes.profile, builder: (_, _) => const ProfilePage()),
      GoRoute(path: Routes.security, builder: (_, _) => const SecurityPage()),
      GoRoute(path: Routes.support, builder: (_, _) => const SupportListPage()),
      // Before the ticket route, which would otherwise take "new" for an id.
      GoRoute(
        path: '${Routes.support}/new',
        builder: (_, state) =>
            NewTicketPage(orderId: state.uri.queryParameters['orderId']),
      ),
      GoRoute(
        path: '${Routes.support}/:ticketId',
        builder: (_, state) =>
            TicketPage(ticketId: state.pathParameters['ticketId']!),
      ),
      GoRoute(
        path: '/orders/:orderId/receipt',
        builder: (_, state) =>
            ReceiptScreen(orderId: state.pathParameters['orderId']!),
      ),
      GoRoute(
        path: '/orders/:orderId/messages',
        builder: (_, state) =>
            OrderChatPage(orderId: state.pathParameters['orderId']!),
      ),
      GoRoute(
        path: '/orders/:orderId',
        builder: (_, state) =>
            OrderScreen(orderId: state.pathParameters['orderId']!),
      ),
    ],
  );
  final push = ref.watch(pushProvider);
  if (push != null) wirePush(ref, router, push);
  ref.onDispose(() {
    router.dispose();
    refresh.dispose();
  });
  return router;
});
