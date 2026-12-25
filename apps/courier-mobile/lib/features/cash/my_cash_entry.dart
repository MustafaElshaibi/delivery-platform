import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/routing/gate.dart';

/// The way to "My cash" from the work and earnings screens. It asks the server for nothing.
class MyCashEntry extends StatelessWidget {
  const MyCashEntry({super.key});

  @override
  Widget build(BuildContext context) => Card(
    margin: EdgeInsets.zero,
    child: ListTile(
      key: const Key('open-my-cash'),
      minTileHeight: 60,
      leading: const Icon(Icons.payments_outlined),
      title: Text(AppStrings.of(context).cash.entry),
      trailing: const Icon(Icons.chevron_right),
      onTap: () => context.push(Routes.cash),
    ),
  );
}
