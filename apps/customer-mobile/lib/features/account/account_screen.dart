import 'package:dp_mobile_core/account.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/support.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/providers.dart';
import '../../core/routing/gate.dart';
import '../courier_application/courier_application_strings.dart';
import '../favourites/favourite_strings.dart';
import '../merchant_application/merchant_application_strings.dart';
import '../nominations/nominations_entry.dart';

/// The account area: who is signed in, addresses, security, help, applying to deliver,
/// adding a store, and signing out.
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
    final app = AppStrings.of(context);
    final theme = Theme.of(context);
    final me = ref.watch(profileProvider).value;
    final phone = me?.phone;
    Widget entry(String key, IconData icon, String title, String route) =>
        ListTile(
          key: Key(key),
          leading: Icon(icon),
          title: Text(title),
          trailing: const Icon(Icons.chevron_right),
          onTap: () => context.push(route),
        );
    return Scaffold(
      appBar: AppBar(automaticallyImplyLeading: false, title: Text(s.account)),
      body: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (me != null) ...[
              Panel(
                child: Row(
                  children: [
                    IconTile(
                      icon: Icons.person_rounded,
                      color: context.palette.tilePeach,
                      size: 56,
                    ),
                    const SizedBox(width: WasselSpace.s4),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            me.displayName,
                            style: theme.textTheme.titleLarge,
                          ),
                          if (phone != null)
                            Text(
                              phone,
                              textDirection: TextDirection.ltr,
                              style: theme.textTheme.bodySmall?.copyWith(
                                color: theme.colorScheme.onSurfaceVariant,
                              ),
                            ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: WasselSpace.s3),
            ],
            const NominationsEntry(),
            Card(
              child: Column(
                children: [
                  entry(
                    'account-profile',
                    Icons.person_outline_rounded,
                    SecurityStrings.of(context).profile,
                    Routes.profile,
                  ),
                  entry(
                    'account-favourites',
                    Icons.favorite_border_rounded,
                    FavouriteStrings.of(context).title,
                    Routes.favourites,
                  ),
                  entry(
                    'account-addresses',
                    Icons.place_outlined,
                    app.addressesTitle,
                    Routes.addresses,
                  ),
                  entry(
                    'account-security',
                    Icons.lock_outline_rounded,
                    SecurityStrings.of(context).title,
                    Routes.security,
                  ),
                  entry(
                    'account-support',
                    Icons.support_agent_rounded,
                    SupportStrings.of(context).title,
                    Routes.support,
                  ),
                  entry(
                    'account-courier',
                    Icons.delivery_dining_outlined,
                    s.entry,
                    Routes.courierApplication,
                  ),
                  entry(
                    'account-merchant',
                    Icons.add_business_outlined,
                    MerchantApplicationStrings.of(context).entry,
                    Routes.merchantApplication,
                  ),
                ],
              ),
            ),
            const SizedBox(height: WasselSpace.s3),
            TextButton.icon(
              key: const Key('account-sign-out'),
              onPressed: () => _signOut(context, ref),
              style: TextButton.styleFrom(
                foregroundColor: theme.colorScheme.error,
              ),
              icon: const Icon(Icons.logout_rounded),
              label: Text(app.signOut),
            ),
          ],
        ),
      ),
    );
  }
}
