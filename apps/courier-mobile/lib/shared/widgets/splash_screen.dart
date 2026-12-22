import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/providers.dart';
import '../../core/routing/gate.dart';
import '../../features/work/duty_controller.dart';

/// Shown while stored credentials and the courier profile load. A failed load (offline, server
/// error) offers a retry instead of redirecting again.
class SplashScreen extends ConsumerWidget {
  const SplashScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context);
    final duty = ref.watch(dutyProvider);
    final error = duty.isLoading ? null : duty.error;
    return Scaffold(
      body: Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: error == null
              ? const CircularProgressIndicator()
              : Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(
                      s.loadFailed,
                      style: Theme.of(context).textTheme.titleMedium,
                    ),
                    const SizedBox(height: 8),
                    Text(failureMessage(error, s), textAlign: TextAlign.center),
                    const SizedBox(height: 24),
                    FilledButton(
                      onPressed: () => ref.invalidate(dutyProvider),
                      child: Text(s.retry),
                    ),
                    // A nominated person may have no courier profile yet.
                    TextButton(
                      key: const Key('splash-nominations'),
                      onPressed: () => context.push(Routes.nominations),
                      child: Text(s.nominations.title),
                    ),
                    TextButton(
                      onPressed: () =>
                          ref.read(authRepositoryProvider).signOut(),
                      child: Text(s.signOut),
                    ),
                  ],
                ),
        ),
      ),
    );
  }
}
