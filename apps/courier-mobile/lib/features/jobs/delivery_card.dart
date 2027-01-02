import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/formatting.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:latlong2/latlong.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../shared/widgets/ui.dart';
import '../support/support_pages.dart';
import 'action_sheets.dart';
import 'cash_block.dart';
import 'change_line.dart';
import 'customer_chat.dart';
import 'delivery_steps.dart';
import 'delivery_time.dart';
import 'external_apps.dart';
import 'job_controller.dart';
import 'route_map.dart';

/// The active delivery: how far it is, where to go now (large, with the map and the phone), the
/// cash to collect and what to hand over. The one next step is in the bar below
/// (`job_action_bar.dart`); the server decides every transition.
class DeliveryCard extends ConsumerWidget {
  const DeliveryCard({super.key, required this.state});

  final JobState state;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context).job;
    final theme = Theme.of(context);
    final d = state.delivery!;
    final step = DeliveryStep.of(d.status.toJson(), s);
    final nominations = AppStrings.of(context).nominations;
    final employer = d.leg == CurrentDeliveryDtoLeg.store
        ? d.employerName ?? nominations.theStore
        : null;
    String money(String minor) =>
        formatMoney(minor, exponent: d.currencyExponent, currency: d.currency);
    final payout = d.payoutMinor;
    final customer = d.customer;
    final notes = customer.courierNotes;

    Future<void> open(Uri uri) async {
      final messenger = ScaffoldMessenger.of(context);
      final ok = await ref.read(externalLauncherProvider)(uri);
      if (!ok) messenger.showSnackBar(SnackBar(content: Text(s.cannotOpen)));
    }

    final pickup = _Stop(
      icon: Icons.storefront_rounded,
      heading: s.pickupFrom,
      name: d.storeName,
      current: step.beforePickup,
      map: _StopButton(
        icon: Icons.navigation_outlined,
        label: s.navigate,
        onPressed: () => open(
          mapsUri(
            d.pickup.lat.toDouble(),
            d.pickup.lng.toDouble(),
            label: d.storeName,
          ),
        ),
      ),
    );
    final dropoff = _Stop(
      icon: Icons.home_rounded,
      heading: s.deliverTo,
      name: customer.name ?? s.customerNoName,
      details: [customer.addressLabel, customer.addressDetails],
      instructions: [
        // Codes this app does not know yet are left out.
        for (final i in customer.deliveryInstructions)
          ...switch (i.toJson()) {
            'CALL_ON_ARRIVAL' => [(Icons.call_outlined, s.callOnArrival)],
            'DO_NOT_RING' => [(Icons.notifications_off_outlined, s.doNotRing)],
            _ => const <(IconData, String)>[],
          },
      ],
      note: notes == null ? null : '${s.notesForCourier}: $notes',
      current: !step.beforePickup,
      map: _StopButton(
        icon: Icons.navigation_outlined,
        label: s.navigate,
        onPressed: () =>
            open(mapsUri(d.dropoff.lat.toDouble(), d.dropoff.lng.toDouble())),
      ),
      call: _StopButton(
        key: const Key('call-customer'),
        icon: Icons.call_outlined,
        label: s.call,
        onPressed: () => open(dialUri(customer.phone)),
      ),
      message: d.messages.chat
          ? MessageCustomerButton(
              key: const Key('message-customer'),
              deliveryId: d.deliveryId,
              unread: d.messages.unread,
            )
          : null,
    );
    const gap = SizedBox(height: WasselSpace.s3);
    return Column(
      key: const Key('delivery-card'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Panel(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                step.title,
                key: const Key('delivery-status'),
                style: theme.textTheme.headlineSmall,
              ),
              Text(
                AppStrings.of(context).cash.order(orderRef(d.orderNumber)),
                key: const Key('delivery-order-number'),
                style: theme.textTheme.titleMedium,
              ),
              if (step.index case final index?) ...[
                gap,
                _Progress(index: index),
              ],
              const SizedBox(height: WasselSpace.s2),
              Text(
                s.customerSeesPosition,
                key: const Key('delivery-position-shared'),
                style: theme.textTheme.bodySmall?.copyWith(
                  color: theme.colorScheme.onSurfaceVariant,
                ),
              ),
            ],
          ),
        ),
        if (d.deliveryWindow case final window?) ...[
          gap,
          DeliveryTime(
            key: const Key('delivery-window'),
            localDate: window.localDate,
            localStart: window.localStart,
            localEnd: window.localEnd,
          ),
        ],
        if (d.arrival case final due?) ...[
          gap,
          ExpectedBy(
            key: const Key('delivery-expected-by'),
            latest: due.latest,
            isLate: due.isLate,
          ),
        ],
        gap,
        // Where to go now comes first.
        if (step.beforePickup) pickup else dropoff,
        gap,
        RouteMap(
          pickup: LatLng(d.pickup.lat.toDouble(), d.pickup.lng.toDouble()),
          dropoff: LatLng(d.dropoff.lat.toDouble(), d.dropoff.lng.toDouble()),
        ),
        Panel(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              CashBlock(
                paidOnline: isPaidOnline(
                  d.paymentMethod?.toJson(),
                  d.cashToCollectMinor,
                ),
                cashToCollectMinor: d.cashToCollectMinor,
                amount: money(d.cashToCollectMinor),
                amountKey: const Key('delivery-cash'),
                cashNotes: [
                  if (employer != null)
                    Text(
                      nominations.handCashTo(employer),
                      key: const Key('delivery-hand-cash'),
                    ),
                  ?changeLine(
                    context,
                    key: const Key('delivery-change'),
                    paysWithMinor: d.customerPaysWithMinor,
                    changeMinor: d.changeNeededMinor,
                    exponent: d.currencyExponent.toInt(),
                    currency: d.currency,
                  ),
                ],
              ),
              gap,
              if (employer != null)
                Text(
                  nominations.paidBy(employer),
                  key: const Key('delivery-paid-by'),
                )
              else if (payout != null)
                Row(
                  children: [
                    Expanded(child: Text(s.yourPay)),
                    const SizedBox(width: WasselSpace.s3),
                    Expanded(
                      child: Text(
                        money(payout),
                        key: const Key('delivery-pay'),
                        textAlign: TextAlign.end,
                        style: theme.textTheme.titleMedium,
                      ),
                    ),
                  ],
                ),
              if (employer != null || payout != null)
                const Divider(height: WasselSpace.s6),
              Text(s.items, style: theme.textTheme.titleSmall),
              const SizedBox(height: WasselSpace.s1),
              for (final item in d.items)
                Text('${item.quantity.toInt()} × ${item.name}'),
            ],
          ),
        ),
        gap,
        if (step.beforePickup) dropoff else pickup,
        gap,
        Wrap(
          alignment: WrapAlignment.center,
          children: [
            TextButton(
              key: const Key('delivery-secondary'),
              onPressed: state.busy
                  ? null
                  : () => step.beforePickup
                        ? showGiveBackDialog(context)
                        : showProblemSheet(context, d),
              child: Text(step.beforePickup ? s.giveBack : s.reportProblem),
            ),
            DeliverySupportButton(orderId: d.orderId),
          ],
        ),
      ],
    );
  }
}

/// Four parts of the way, filled up to now. The title above says the same in words.
class _Progress extends StatelessWidget {
  const _Progress({required this.index});

  final int index;

  @override
  Widget build(BuildContext context) => JourneyTrack(
    step: index,
    // It stands still: the courier's phone is open for hours.
    live: false,
    showLabels: false,
    stops: const [
      JourneyStop(Icons.check_rounded, ''),
      JourneyStop(Icons.storefront_rounded, ''),
      JourneyStop(Icons.shopping_bag_rounded, ''),
      JourneyStop(Icons.delivery_dining_rounded, ''),
    ],
  );
}

/// The store or the customer. The [current] one is large; the other waits its turn.
class _Stop extends StatelessWidget {
  const _Stop({
    required this.icon,
    required this.heading,
    required this.name,
    required this.current,
    required this.map,
    this.call,
    this.message,
    this.details = const [],
    this.instructions = const [],
    this.note,
  });

  final IconData icon;
  final String heading;
  final String name;
  final bool current;
  final Widget map;
  final Widget? call;
  final Widget? message;
  final List<String> details;

  /// What the customer asked for at the door.
  final List<(IconData, String)> instructions;
  final String? note;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final palette = context.palette;
    return Panel(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              IconTile(
                icon: icon,
                color: current ? palette.tileButter : palette.tileCream,
                size: current ? 52 : 40,
              ),
              const SizedBox(width: WasselSpace.s3),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      heading,
                      style: theme.textTheme.bodySmall?.copyWith(
                        color: theme.colorScheme.onSurfaceVariant,
                      ),
                    ),
                    Text(
                      name,
                      style: current
                          ? theme.textTheme.titleLarge
                          : theme.textTheme.titleMedium,
                    ),
                    for (final line in details) Text(line),
                  ],
                ),
              ),
            ],
          ),
          for (final (icon, text) in instructions) ...[
            const SizedBox(height: WasselSpace.s2),
            Notice(message: text, icon: icon),
          ],
          if (note case final text?) ...[
            const SizedBox(height: WasselSpace.s3),
            Notice(
              message: text,
              icon: Icons.chat_bubble_outline_rounded,
              tone: Tone.neutral,
            ),
          ],
          const SizedBox(height: WasselSpace.s3),
          ButtonPair(main: map, other: call),
          if (message case final button?) ...[
            const SizedBox(height: WasselSpace.s2),
            button,
          ],
        ],
      ),
    );
  }
}

class _StopButton extends StatelessWidget {
  const _StopButton({
    super.key,
    required this.icon,
    required this.label,
    required this.onPressed,
  });

  final IconData icon;
  final String label;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) => OutlinedButton.icon(
    onPressed: onPressed,
    icon: Icon(icon),
    label: Text(label),
  );
}
