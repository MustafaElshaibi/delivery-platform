import 'package:dp_mobile_core/account.dart';
import 'package:dp_mobile_core/support.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/routing/gate.dart';
import '../courier_application/courier_application_strings.dart';
import '../nominations/nominations_entry.dart';

/// The account area: help, and applying to deliver.
class AccountScreen extends StatelessWidget {
  const AccountScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final s = CourierApplicationStrings.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(s.account)),
      body: ListView(
        children: [
          ListTile(
            key: const Key('account-security'),
            leading: const Icon(Icons.lock_outline),
            title: Text(SecurityStrings.of(context).title),
            trailing: const Icon(Icons.chevron_right),
            onTap: () => context.push(Routes.security),
          ),
          ListTile(
            key: const Key('account-support'),
            leading: const Icon(Icons.support_agent),
            title: Text(SupportStrings.of(context).title),
            trailing: const Icon(Icons.chevron_right),
            onTap: () => context.push(Routes.support),
          ),
          ListTile(
            key: const Key('account-courier'),
            leading: const Icon(Icons.delivery_dining_outlined),
            title: Text(s.entry),
            trailing: const Icon(Icons.chevron_right),
            onTap: () => context.push(Routes.courierApplication),
          ),
          const NominationsEntry(),
        ],
      ),
    );
  }
}
