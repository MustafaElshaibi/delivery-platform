import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/account.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/support.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/routing/gate.dart';
import '../claims/claim_strings.dart';
import '../nominations/nominations_entry.dart';
import '../work/duty_controller.dart';

/// "Approved · Motorcycle" of a courier, in the app's language.
String courierSummary(CourierDto courier, AppStrings s) {
  final status = switch (courier.status) {
    CourierDtoStatus.approved => s.statusApproved,
    CourierDtoStatus.applied => s.statusApplied,
    CourierDtoStatus.rejected => s.statusRejected,
    CourierDtoStatus.suspended => s.statusSuspended,
    _ => courier.status.toJson(),
  };
  final vehicle = switch (courier.vehicleType) {
    CourierDtoVehicleType.motorcycle => s.vehicleMotorcycle,
    CourierDtoVehicleType.car => s.vehicleCar,
    CourierDtoVehicleType.bicycle => s.vehicleBicycle,
    CourierDtoVehicleType.onFoot => s.vehicleOnFoot,
    _ => courier.vehicleType.toJson(),
  };
  return '$status · $vehicle';
}

/// Who is signed in, security, help, and signing out (which goes offline first).
class AccountScreen extends ConsumerWidget {
  const AccountScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context);
    final theme = Theme.of(context);
    final duty = ref.watch(dutyProvider).value;
    final courier = duty?.courier;
    final muted = theme.textTheme.bodySmall?.copyWith(
      color: theme.colorScheme.onSurfaceVariant,
    );
    Widget entry(String key, IconData icon, String title, String route) =>
        ListTile(
          key: Key(key),
          minTileHeight: 60,
          leading: Icon(icon),
          title: Text(title),
          trailing: const Icon(Icons.chevron_right),
          onTap: () => context.push(route),
        );
    return Scaffold(
      appBar: AppBar(
        automaticallyImplyLeading: false,
        title: Text(s.navAccount),
      ),
      body: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (courier != null) ...[
              Panel(
                child: Row(
                  children: [
                    IconTile(
                      icon: Icons.delivery_dining_rounded,
                      color: context.palette.tileButter,
                      size: 56,
                    ),
                    const SizedBox(width: WasselSpace.s4),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            courier.displayName,
                            style: theme.textTheme.titleLarge,
                          ),
                          Text(courierSummary(courier, s), style: muted),
                          if (courier.phone case final phone?)
                            Text(
                              phone,
                              textDirection: TextDirection.ltr,
                              style: muted,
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
              margin: const EdgeInsets.only(bottom: WasselSpace.s3),
              child: ListTile(
                key: const Key('open-claims'),
                leading: const Icon(Icons.fact_check_outlined),
                title: Text(ClaimStrings.of(s.locale.languageCode).title),
                trailing: const Icon(Icons.chevron_right),
                onTap: () => context.push(Routes.claims),
              ),
            ),
            Card(
              margin: EdgeInsets.zero,
              child: Column(
                children: [
                  entry(
                    'open-profile',
                    Icons.person_outline_rounded,
                    SecurityStrings.of(context).profile,
                    Routes.profile,
                  ),
                  const Divider(indent: 56),
                  entry(
                    'open-security',
                    Icons.lock_outline_rounded,
                    SecurityStrings.of(context).title,
                    Routes.security,
                  ),
                  const Divider(indent: 56),
                  entry(
                    'open-support',
                    Icons.support_agent_rounded,
                    SupportStrings.of(context).title,
                    Routes.support,
                  ),
                ],
              ),
            ),
            const SizedBox(height: WasselSpace.s3),
            TextButton.icon(
              key: const Key('sign-out'),
              onPressed: duty?.busy ?? false
                  ? null
                  : ref.read(dutyProvider.notifier).signOut,
              style: TextButton.styleFrom(
                foregroundColor: theme.colorScheme.error,
              ),
              icon: const Icon(Icons.logout_rounded),
              label: Text(s.signOut),
            ),
          ],
        ),
      ),
    );
  }
}
