import 'package:dp_mobile_core/design.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../features/courier_application/courier_application_strings.dart';

/// The bottom bar around the four main places. Everything else opens above it.
class AppShell extends StatelessWidget {
  const AppShell({super.key, required this.shell});

  final StatefulNavigationShell shell;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    return PopScope(
      // The phone's back button returns to home before it leaves the app.
      canPop: shell.currentIndex == 0,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) shell.goBranch(0);
      },
      child: Scaffold(
        body: shell,
        bottomNavigationBar: DecoratedBox(
          decoration: BoxDecoration(
            border: Border(top: BorderSide(color: context.palette.border)),
          ),
          child: NavigationBar(
            selectedIndex: shell.currentIndex,
            onDestinationSelected: (i) => shell.goBranch(
              i,
              // Tapping the open tab goes back to its start.
              initialLocation: i == shell.currentIndex,
            ),
            destinations: [
              NavigationDestination(
                key: const Key('open-home'),
                icon: const Icon(Icons.home_outlined),
                selectedIcon: const Icon(Icons.home_rounded),
                label: s.navHome,
              ),
              NavigationDestination(
                key: const Key('open-search'),
                icon: const Icon(Icons.search_rounded),
                label: s.navSearch,
              ),
              NavigationDestination(
                key: const Key('open-orders'),
                icon: const Icon(Icons.receipt_long_outlined),
                selectedIcon: const Icon(Icons.receipt_long_rounded),
                label: s.navOrders,
              ),
              NavigationDestination(
                key: const Key('open-account'),
                icon: const Icon(Icons.person_outline_rounded),
                selectedIcon: const Icon(Icons.person_rounded),
                label: CourierApplicationStrings.of(context).account,
              ),
            ],
          ),
        ),
      ),
    );
  }
}
