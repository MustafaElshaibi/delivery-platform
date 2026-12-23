import 'package:dp_api_client/dp_api_client.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../shop_providers.dart';

/// Delivery statuses while a courier holds the order (the only time a code exists, D-025).
const _inProgress = {'ASSIGNED', 'AT_STORE', 'PICKED_UP', 'EN_ROUTE'};

bool deliveryInProgress(String? deliveryStatus) =>
    deliveryStatus != null && _inProgress.contains(deliveryStatus);

/// Whether the handover needs the code, and its state; never the code itself.
final deliveryPinProvider = FutureProvider.family<DeliveryPinDto, String>(
  (ref, orderId) => ref.watch(orderRepositoryProvider).deliveryPin(orderId),
  retry: noRetry,
);

/// Codes this app was given, by confirmation id. The server keeps only a hash and returns a code
/// once, in the response that issued it; a new courier (new confirmation id) voids the old one.
/// Kept in memory only: after a restart the customer asks for a new code.
class IssuedPins extends Notifier<Map<String, String>> {
  @override
  Map<String, String> build() => const {};

  void remember(String confirmationId, String pin) =>
      state = {...state, confirmationId: pin};
}

final issuedPinsProvider = NotifierProvider<IssuedPins, Map<String, String>>(
  IssuedPins.new,
);

/// The delivery code on the order screen (D-025). Shown only for deliveries that need it.
class DeliveryPinCard extends ConsumerStatefulWidget {
  const DeliveryPinCard({super.key, required this.orderId});

  final String orderId;

  @override
  ConsumerState<DeliveryPinCard> createState() => _DeliveryPinCardState();
}

class _DeliveryPinCardState extends ConsumerState<DeliveryPinCard> {
  bool _busy = false;
  String? _error;

  Future<void> _issue() async {
    final s = AppStrings.of(context);
    final orderId = widget.orderId;
    setState(() {
      _busy = true;
      _error = null;
    });
    // The code comes only in this answer: kept even if the customer has left the screen.
    final providers = ProviderScope.containerOf(context, listen: false);
    final pins = ref.read(issuedPinsProvider.notifier);
    try {
      final issued = await ref
          .read(orderRepositoryProvider)
          .issueDeliveryPin(orderId);
      if (issued.confirmationId != null && issued.pin != null) {
        pins.remember(issued.confirmationId!, issued.pin!);
      }
      providers.invalidate(deliveryPinProvider(orderId));
    } catch (error) {
      if (mounted) setState(() => _error = failureMessage(error, s));
      providers.invalidate(deliveryPinProvider(orderId));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final theme = Theme.of(context);
    final view = ref.watch(deliveryPinProvider(widget.orderId)).value;
    if (view == null || !view.pinRequired || view.state == null) {
      return const SizedBox.shrink();
    }
    final state = view.state!.toJson();
    final pin = view.confirmationId == null
        ? null
        : ref.watch(issuedPinsProvider)[view.confirmationId];
    final showing = state == 'ACTIVE' && pin != null;

    final List<Widget> body = switch (state) {
      'CONFIRMED' => [Text(s.pinConfirmed, key: const Key('pin-confirmed'))],
      'LOCKED' => [
        Text(
          s.pinLocked,
          key: const Key('pin-locked'),
          style: TextStyle(color: theme.colorScheme.error),
        ),
      ],
      _ => [
        if (showing) ...[
          Semantics(
            label: s.pinTitle,
            child: Text(
              pin,
              key: const Key('delivery-pin'),
              textDirection: TextDirection.ltr,
              textAlign: TextAlign.center,
              style: theme.textTheme.displayMedium?.copyWith(
                letterSpacing: 12,
                color: theme.colorScheme.primary,
              ),
            ),
          ),
          const SizedBox(height: 8),
          Text(s.pinHint),
        ],
        if (state == 'EXPIRED')
          Text(s.pinExpired, key: const Key('pin-expired')),
        if (_error != null)
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Text(
              _error!,
              style: TextStyle(color: theme.colorScheme.error),
            ),
          ),
        const SizedBox(height: 8),
        // Asking again replaces the code: offered as the main action only when none is shown,
        // and not once the customer has had the most codes allowed (D-025).
        if (view.issuesLeft == 0)
          Text(s.pinIssueLimit, key: const Key('pin-issue-limit'))
        else if (showing)
          TextButton(
            key: const Key('pin-new'),
            onPressed: _busy ? null : _issue,
            child: Text(s.pinNew),
          )
        else
          FilledButton(
            key: const Key('pin-show'),
            onPressed: _busy ? null : _issue,
            child: Text(s.pinShow),
          ),
      ],
    };

    return Card(
      key: const Key('pin-card'),
      margin: const EdgeInsets.only(top: 12),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(s.pinTitle, style: theme.textTheme.titleMedium),
            const SizedBox(height: 8),
            ...body,
          ],
        ),
      ),
    );
  }
}
