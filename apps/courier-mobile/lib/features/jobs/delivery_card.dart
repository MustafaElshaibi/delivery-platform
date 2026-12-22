import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/formatting.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../support/support_pages.dart';
import 'action_sheets.dart';
import 'external_apps.dart';
import 'job_controller.dart';
import 'job_repository.dart';

/// The active delivery: where to go, what to hand over, the cash to collect, and the one next
/// step. The server decides every transition; buttons only offer the step the status allows.
class DeliveryCard extends ConsumerWidget {
  const DeliveryCard({super.key, required this.state});

  final JobState state;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context).job;
    final theme = Theme.of(context);
    final d = state.delivery!;
    final status = d.status.toJson();
    final controller = ref.read(jobProvider.notifier);
    final busy = state.busy;
    final nominations = AppStrings.of(context).nominations;
    final employer = d.leg == CurrentDeliveryDtoLeg.store
        ? d.employerName ?? nominations.theStore
        : null;
    final beforePickup = status == 'ASSIGNED' || status == 'AT_STORE';
    final cash = formatMoney(
      d.cashToCollectMinor,
      exponent: d.currencyExponent,
      currency: d.currency,
    );

    Future<void> open(Uri uri) async {
      final messenger = ScaffoldMessenger.of(context);
      final ok = await ref.read(externalLauncherProvider)(uri);
      if (!ok) messenger.showSnackBar(SnackBar(content: Text(s.cannotOpen)));
    }

    final (
      String title,
      String? label,
      DeliveryAction? next,
    ) = switch (status) {
      'ASSIGNED' => (s.statusAssigned, s.arrived, DeliveryAction.arrived),
      'AT_STORE' => (s.statusAtStore, s.pickedUp, DeliveryAction.pickedUp),
      'PICKED_UP' => (s.statusPickedUp, s.departed, DeliveryAction.departed),
      'EN_ROUTE' => (s.statusEnRoute, s.delivered, DeliveryAction.delivered),
      _ => (status, null, null),
    };
    final waitingForStore = status == 'AT_STORE' && d.orderStatus != 'READY';

    Future<void> onNext() async {
      if (next == DeliveryAction.delivered) {
        await showDeliveredSheet(context, d);
      } else if (next != null) {
        await controller.act(next);
      }
    }

    final customer = d.customer;
    return Card(
      key: const Key('delivery-card'),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              title,
              key: const Key('delivery-status'),
              style: theme.textTheme.headlineSmall,
            ),
            const SizedBox(height: 4),
            Text(
              s.customerSeesPosition,
              key: const Key('delivery-position-shared'),
              style: theme.textTheme.bodySmall,
            ),
            const SizedBox(height: 12),
            _Place(
              heading: s.pickupFrom,
              name: d.storeName,
              trailing: IconButton(
                tooltip: s.navigate,
                icon: const Icon(Icons.map_outlined),
                onPressed: () => open(
                  mapsUri(
                    d.pickup.lat.toDouble(),
                    d.pickup.lng.toDouble(),
                    label: d.storeName,
                  ),
                ),
              ),
            ),
            const Divider(),
            _Place(
              heading: s.deliverTo,
              name: customer.name ?? s.customerNoName,
              details: [
                customer.addressLabel,
                customer.addressDetails,
                if (customer.courierNotes != null)
                  '${s.notesForCourier}: ${customer.courierNotes}',
              ],
              trailing: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  IconButton(
                    key: const Key('call-customer'),
                    tooltip: s.call,
                    icon: const Icon(Icons.call_outlined),
                    onPressed: () => open(dialUri(customer.phone)),
                  ),
                  IconButton(
                    tooltip: s.navigate,
                    icon: const Icon(Icons.map_outlined),
                    onPressed: () => open(
                      mapsUri(
                        d.dropoff.lat.toDouble(),
                        d.dropoff.lng.toDouble(),
                      ),
                    ),
                  ),
                ],
              ),
            ),
            const Divider(),
            Text(s.items, style: theme.textTheme.titleSmall),
            for (final item in d.items)
              Text('${item.quantity.toInt()} × ${item.name}'),
            const SizedBox(height: 8),
            Text(
              '${s.cashToCollect}: $cash',
              key: const Key('delivery-cash'),
              style: theme.textTheme.titleMedium,
            ),
            if (employer != null) ...[
              Text(
                nominations.handCashTo(employer),
                key: const Key('delivery-hand-cash'),
                style: theme.textTheme.titleMedium,
              ),
              Text(
                nominations.paidBy(employer),
                key: const Key('delivery-paid-by'),
              ),
            ] else if (d.payoutMinor != null)
              Text(
                '${s.yourPay}: ${formatMoney(d.payoutMinor!, exponent: d.currencyExponent, currency: d.currency)}',
                key: const Key('delivery-pay'),
              ),
            const SizedBox(height: 16),
            if (waitingForStore)
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: Text(s.waitingForReady, key: const Key('waiting-ready')),
              ),
            if (label != null)
              FilledButton(
                key: const Key('delivery-next'),
                onPressed: busy || waitingForStore ? null : onNext,
                child: busy
                    ? const SizedBox.square(
                        dimension: 20,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : Text(label),
              ),
            const SizedBox(height: 8),
            TextButton(
              key: const Key('delivery-secondary'),
              onPressed: busy
                  ? null
                  : () => beforePickup
                        ? showGiveBackDialog(context)
                        : showProblemSheet(context, d),
              child: Text(beforePickup ? s.giveBack : s.reportProblem),
            ),
            DeliverySupportButton(orderId: d.orderId),
          ],
        ),
      ),
    );
  }
}

class _Place extends StatelessWidget {
  const _Place({
    required this.heading,
    required this.name,
    this.details = const [],
    this.trailing,
  });

  final String heading;
  final String name;
  final List<String> details;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(heading, style: theme.textTheme.labelMedium),
              Text(name, style: theme.textTheme.titleMedium),
              for (final line in details) Text(line),
            ],
          ),
        ),
        ?trailing,
      ],
    );
  }
}
