import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/providers.dart';
import '../../features/shop_providers.dart';
import 'brand_logo.dart';

/// Shown while stored credentials and the profile load. A failed profile load (offline, server
/// error) offers a retry instead of redirecting again.
class SplashScreen extends ConsumerWidget {
  const SplashScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context);
    final profile = ref.watch(profileProvider);
    final error = profile.isLoading ? null : profile.error;
    final palette = context.palette;
    if (error == null) {
      return Scaffold(
        backgroundColor: palette.header,
        body: Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Appear(child: BrandLogo(height: 72)),
              const SizedBox(height: WasselSpace.s8),
              SizedBox.square(
                dimension: 28,
                child: CircularProgressIndicator(
                  strokeWidth: 3,
                  color: palette.onHeader,
                ),
              ),
            ],
          ),
        ),
      );
    }
    return Scaffold(
      body: Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              WasselMark(size: 64, color: palette.header),
              const SizedBox(height: 24),
              Text(
                s.loadFailed,
                style: Theme.of(context).textTheme.titleMedium,
              ),
              const SizedBox(height: 8),
              Text(failureMessage(error, s), textAlign: TextAlign.center),
              const SizedBox(height: 24),
              FilledButton(
                // What else loaded while the server was away failed with it.
                onPressed: () => ref
                  ..invalidate(profileProvider)
                  ..invalidate(addressesProvider)
                  ..invalidate(cartProvider),
                child: Text(s.retry),
              ),
              TextButton(
                onPressed: () => ref.read(authRepositoryProvider).signOut(),
                child: Text(s.signOut),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
