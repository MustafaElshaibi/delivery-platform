import 'dart:async';

import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../features/account/account_screen.dart';
import '../../features/account/security_page.dart';
import '../../features/cash/my_cash_screen.dart';
import '../../features/claims/claims_screen.dart';
import '../../features/jobs/customer_chat.dart';
import '../../features/authentication/presentation/reset_password_screen.dart';
import '../../features/authentication/presentation/second_factor_page.dart';
import '../../features/authentication/presentation/sign_in_screen.dart';
import '../../features/evidence/evidence_controller.dart';
import '../../features/nominations/nominations_screen.dart';
import '../../features/notifications/notifications_screen.dart';
import '../../features/support/support_pages.dart';
import '../../features/earnings/earnings_screen.dart';
import '../../features/earnings/statements/statement_detail_screen.dart';
import '../../features/earnings/statements/statements_screen.dart';
import '../../features/work/duty_controller.dart';
import '../../features/work/work_screen.dart';
import '../../shared/widgets/app_shell.dart';
import '../../shared/widgets/splash_screen.dart';
import '../providers.dart';
import 'gate.dart';
import 'push_routing.dart';

/// One router for the app's lifetime, refreshed when the session or the courier profile
/// changes, so the navigation stack survives updates.
final routerProvider = Provider<GoRouter>((ref) {
  final refresh = ValueNotifier<int>(0);
  ref.listen(sessionStateProvider, (_, next) {
    // However the session ended, its last incident report does not stay on the phone (D-095).
    if (next.value is SignedOut) {
      unawaited(ref.read(evidenceStoreProvider).write(null));
    }
    refresh.value++;
  });
  ref.listen(dutyProvider.select((d) => d.hasValue), (_, _) => refresh.value++);

  final router = GoRouter(
    initialLocation: Routes.splash,
    refreshListenable: refresh,
    redirect: (context, state) => gate(
      session: ref.read(sessionStateProvider).value ?? const SessionRestoring(),
      dutyLoaded: ref.read(dutyProvider).hasValue,
      location: state.matchedLocation,
    ),
    routes: [
      GoRoute(path: Routes.splash, builder: (_, _) => const SplashScreen()),
      GoRoute(path: Routes.signIn, builder: (_, _) => const SignInScreen()),
      GoRoute(
        path: Routes.secondFactor,
        builder: (_, _) => const SecondFactorPage(),
      ),
      GoRoute(
        path: Routes.resetPassword,
        builder: (_, _) => const ResetPasswordScreen(),
      ),
      // The bottom bar. The work screen stays alive under the other tabs.
      StatefulShellRoute.indexedStack(
        builder: (_, _, shell) => AppShell(shell: shell),
        branches: [
          StatefulShellBranch(
            routes: [
              GoRoute(path: Routes.work, builder: (_, _) => const WorkScreen()),
            ],
          ),
          StatefulShellBranch(
            routes: [
              GoRoute(
                path: Routes.earnings,
                builder: (_, _) => const EarningsScreen(),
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
        path: Routes.statements,
        builder: (_, _) => const StatementsScreen(),
      ),
      GoRoute(
        path: '${Routes.statements}/:id',
        builder: (_, state) =>
            StatementDetailScreen(statementId: state.pathParameters['id']!),
      ),
      GoRoute(
        path: Routes.notifications,
        builder: (_, _) => const NotificationsScreen(),
      ),
      GoRoute(path: Routes.claims, builder: (_, _) => const ClaimsScreen()),
      GoRoute(
        path: Routes.nominations,
        builder: (_, _) => const NominationsScreen(),
      ),
      GoRoute(
        path: '/deliveries/:deliveryId/messages',
        builder: (_, state) =>
            CustomerChatPage(deliveryId: state.pathParameters['deliveryId']!),
      ),
      GoRoute(path: Routes.cash, builder: (_, _) => const MyCashScreen()),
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
