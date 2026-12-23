import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../work/duty_controller.dart';

/// Tells a merchant courier that store deliveries are not in the platform's pay or cash figures
/// (D-011, D-012). Empty for platform couriers.
class StoreDeliveryNote extends ConsumerWidget {
  const StoreDeliveryNote({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final courier = ref.watch(dutyProvider).value?.courier;
    if (courier == null || courier.kind != CourierDtoKind.merchant) {
      return const SizedBox.shrink();
    }
    final s = AppStrings.of(context).nominations;
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Notice(
        key: const Key('store-delivery-note'),
        message: s.notCounted(courier.employerName ?? s.theStore),
        icon: Icons.storefront_outlined,
      ),
    );
  }
}
