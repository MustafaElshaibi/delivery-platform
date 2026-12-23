import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/routing/gate.dart';
import 'nomination_repository.dart';
import 'nomination_strings.dart';

/// The way to the nominations, shown only while one is waiting. Loading, none and a failed
/// request all show nothing, so the screen around it never waits.
class NominationsEntry extends ConsumerStatefulWidget {
  const NominationsEntry({super.key});

  @override
  ConsumerState<NominationsEntry> createState() => _NominationsEntryState();
}

class _NominationsEntryState extends ConsumerState<NominationsEntry> {
  late final AppLifecycleListener _lifecycle;

  @override
  void initState() {
    super.initState();
    // A store may nominate while the app is in the background.
    _lifecycle = AppLifecycleListener(
      onResume: () => ref.invalidate(nominationsProvider),
    );
  }

  @override
  void dispose() {
    _lifecycle.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final pending = ref.watch(nominationsProvider).value;
    if (pending == null || pending.isEmpty) return const SizedBox.shrink();
    final s = NominationStrings.of(context);
    return Card(
      color: Theme.of(context).colorScheme.tertiaryContainer,
      margin: const EdgeInsets.fromLTRB(16, 12, 16, 0),
      child: ListTile(
        key: const Key('open-nominations'),
        leading: const Icon(Icons.delivery_dining_outlined),
        title: Text(s.entry),
        trailing: const Icon(Icons.chevron_right),
        onTap: () => context.push(Routes.nominations),
      ),
    );
  }
}
