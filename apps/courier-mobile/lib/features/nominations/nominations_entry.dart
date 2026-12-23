import 'package:dp_mobile_core/design.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/routing/gate.dart';
import 'nomination_repository.dart';

/// The way to the nominations, shown only while one is waiting. Loading, none and a failed
/// request all show nothing, so the work screen never waits for it.
class NominationsEntry extends ConsumerWidget {
  const NominationsEntry({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final pending = ref.watch(nominationsProvider).value;
    if (pending == null || pending.isEmpty) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.only(bottom: WasselSpace.s3),
      child: Card(
        margin: EdgeInsets.zero,
        color: context.palette.warningSoft,
        child: ListTile(
          key: const Key('open-nominations'),
          leading: const Icon(Icons.storefront_outlined),
          title: Text(AppStrings.of(context).nominations.title),
          trailing: const Icon(Icons.chevron_right),
          onTap: () => context.push(Routes.nominations),
        ),
      ),
    );
  }
}
