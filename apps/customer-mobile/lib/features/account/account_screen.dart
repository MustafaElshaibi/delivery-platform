import 'package:dp_mobile_core/account.dart';
import 'package:dp_mobile_core/support.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/providers.dart';
import '../../core/routing/gate.dart';
import '../courier_application/courier_application_strings.dart';
import '../merchant_application/merchant_application_strings.dart';
import '../nominations/nominations_entry.dart';

/// The account area: help, applying to deliver and adding a store.
class AccountScreen extends ConsumerWidget {
  const AccountScreen({super.key});

  Future<void> _signOut(BuildContext context, WidgetRef ref) async {
    final s = AppStrings.of(context);
    final auth = ref.read(authRepositoryProvider);
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialog) => AlertDialog(
        title: Text(s.signOut),
        content: Text(s.signOutConfirm),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(dialog).pop(false),
            child: Text(s.cancel),
          ),
          FilledButton(
            key: const Key('sign-out-confirm'),
            onPressed: () => Navigator.of(dialog).pop(true),
            child: Text(s.signOut),
          ),
        ],
      ),
    );
    if (confirmed ?? false) await auth.signOut();
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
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
          ListTile(
            key: const Key('account-merchant'),
            leading: const Icon(Icons.add_business_outlined),
            title: Text(MerchantApplicationStrings.of(context).entry),
            trailing: const Icon(Icons.chevron_right),
            onTap: () => context.push(Routes.merchantApplication),
          ),
          ListTile(
            key: const Key('account-sign-out'),
            leading: const Icon(Icons.logout),
            title: Text(AppStrings.of(context).signOut),
            onTap: () => _signOut(context, ref),
          ),
        ],
      ),
    );
  }
}
