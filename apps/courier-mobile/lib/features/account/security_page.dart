import 'package:dp_mobile_core/account.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/providers.dart';
import '../../shared/widgets/phone_country.dart';
import '../work/duty_controller.dart';

final securityRepositoryProvider = Provider(
  (ref) => SecurityRepository(ref.watch(mobileApiProvider)),
);

/// The shared account security screen (mobile-core) wired to this app's session.
class SecurityPage extends ConsumerWidget {
  const SecurityPage({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) =>
      SecurityScreen(repository: ref.watch(securityRepositoryProvider));
}

/// The shared page of name, phone and email (T-MOBILE-014).
class ProfilePage extends ConsumerWidget {
  const ProfilePage({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) => ProfileScreen(
    repository: ref.watch(securityRepositoryProvider),
    phoneCountryButton: const PhoneCountryButton(),
    phoneCountry: () => ref.read(phoneCountryProvider).code,
    canRename: false,
    onChanged: () => ref.read(dutyProvider.notifier).reload(),
  );
}
