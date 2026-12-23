import 'package:dp_mobile_core/account.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/providers.dart';

/// The shared second sign-in step (mobile-core) wired to this app's session.
class SecondFactorPage extends ConsumerWidget {
  const SecondFactorPage({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) =>
      SecondFactorScreen(mobile: ref.watch(mobileApiProvider));
}
