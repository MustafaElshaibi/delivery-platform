import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/providers.dart';
import '../../core/routing/gate.dart';

/// Home for a signed-in customer; browsing stores comes with the rest of T-MOBILE-003.
class HomeScreen extends ConsumerWidget {
  const HomeScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context);
    final me = ref.watch(profileProvider).value;
    return Scaffold(
      appBar: AppBar(
        title: Text(s.appTitle),
        actions: [
          TextButton(
            onPressed: () => ref.read(authRepositoryProvider).signOut(),
            child: Text(s.signOut),
          ),
        ],
      ),
      body: Column(
        children: [
          if (me != null && !me.phoneVerified) const VerifyPhoneBanner(),
          Expanded(
            child: Center(
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(
                      s.welcome(me?.displayName ?? ''),
                      style: Theme.of(context).textTheme.headlineSmall,
                    ),
                    const SizedBox(height: 12),
                    Text(s.homeComingSoon, textAlign: TextAlign.center),
                  ],
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// Reminds an unverified customer that ordering needs a confirmed phone (D-021).
class VerifyPhoneBanner extends StatelessWidget {
  const VerifyPhoneBanner({super.key});

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    return MaterialBanner(
      content: Text(s.verifyBanner),
      actions: [
        TextButton(
          onPressed: () => context.go(Routes.verifyPhone),
          child: Text(s.verifyNow),
        ),
      ],
    );
  }
}
