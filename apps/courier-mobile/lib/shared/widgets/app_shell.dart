import 'package:dp_mobile_core/design.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../features/earnings/earnings_screen.dart';

/// The bottom bar around the three main places. Everything else opens above it.
class AppShell extends ConsumerWidget {
  const AppShell({super.key, required this.shell});

  final StatefulNavigationShell shell;

  static const _earnings = 1;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context);
    return PopScope(
      // The phone's back button returns to work before it leaves the app.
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
            onDestinationSelected: (i) {
              // The tab keeps its place, but not old amounts.
              if (i == _earnings) ref.invalidate(earningsProvider);
              shell.goBranch(i, initialLocation: i == shell.currentIndex);
            },
            destinations: [
              NavigationDestination(
                key: const Key('open-work'),
                icon: const Icon(Icons.delivery_dining_outlined),
                selectedIcon: const Icon(Icons.delivery_dining_rounded),
                label: s.navWork,
              ),
              NavigationDestination(
                key: const Key('open-earnings'),
                icon: const Icon(Icons.payments_outlined),
                selectedIcon: const Icon(Icons.payments_rounded),
                label: s.job.earningsTitle,
              ),
              NavigationDestination(
                key: const Key('open-account'),
                icon: const Icon(Icons.person_outline_rounded),
                selectedIcon: const Icon(Icons.person_rounded),
                label: s.navAccount,
              ),
            ],
          ),
        ),
      ),
    );
  }
}
