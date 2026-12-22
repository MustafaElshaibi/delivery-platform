import 'package:dp_mobile_core/account.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/providers.dart';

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
