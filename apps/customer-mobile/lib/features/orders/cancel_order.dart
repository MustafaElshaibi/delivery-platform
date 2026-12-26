import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../shop_providers.dart';
import 'order_screens.dart';

/// The status the app says it saw when cancelling, when the server says the customer can
/// (`customerCanCancel`: before acceptance, D-007, and until the deadline of an accepted later
/// order, D-109). A status this version does not know offers nothing.
OrderActionDtoExpectedStatus? _cancellable(OrderDto order) =>
    !order.customerCanCancel
    ? null
    : switch (order.status) {
        OrderDtoStatus.awaitingPayment =>
          OrderActionDtoExpectedStatus.awaitingPayment,
        OrderDtoStatus.placed => OrderActionDtoExpectedStatus.placed,
        OrderDtoStatus.accepted => OrderActionDtoExpectedStatus.accepted,
        _ => null,
      };

/// One Idempotency-Key per order and shown status (the whole request), kept while the app runs:
/// trying again after a lost answer, even from a reopened sheet, replays the first result.
final _cancelKeysProvider = Provider<Map<(String, Object), String>>(
  (ref) => {},
);

/// Orders whose cancellation the server refused because they had moved on, with its code.
class RefusedCancellations extends Notifier<Map<String, String>> {
  @override
  Map<String, String> build() => const {};

  void add(String orderId, String code) => state = {...state, orderId: code};
}

final refusedCancellationsProvider =
    NotifierProvider<RefusedCancellations, Map<String, String>>(
      RefusedCancellations.new,
    );

/// "Cancel order" while it is possible, and why it did not happen when the server refused.
class OrderCancelSection extends ConsumerWidget {
  const OrderCancelSection({super.key, required this.order, this.offer = true});

  final OrderDto order;

  /// False while the screen already offers to cancel (a changed order waits for an answer).
  final bool offer;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context);
    final expected = _cancellable(order);
    final refused = ref.watch(refusedCancellationsProvider)[order.id];
    final String? notice = refused == null
        ? null
        // These say what to do themselves, whatever the order is now.
        : refused == 'CANCELLATION_DEADLINE_PASSED' ||
              refused == 'DELIVERY_ALREADY_PICKED_UP'
        ? s.forCode(refused)
        : switch (order.status) {
            OrderDtoStatus.accepted ||
            OrderDtoStatus.preparing ||
            OrderDtoStatus.ready => s.cancelAccepted,
            OrderDtoStatus.cancelled => null,
            _ => s.cancelChanged,
          };
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (notice != null) ...[
          const SizedBox(height: 16),
          Semantics(
            liveRegion: true,
            child: Text(
              notice,
              key: const Key('cancel-refused'),
              style: TextStyle(color: Theme.of(context).colorScheme.error),
            ),
          ),
        ],
        if (expected != null && offer) ...[
          const SizedBox(height: 16),
          OutlinedButton(
            key: const Key('cancel-order'),
            onPressed: () => showModalBottomSheet<void>(
              context: context,
              // Closed only by its buttons: an attempt in flight must be seen to its end.
              isDismissible: false,
              enableDrag: false,
              isScrollControlled: true,
              builder: (_) =>
                  _CancelSheet(orderId: order.id, expected: expected),
            ),
            child: Text(s.cancelOrder),
          ),
        ],
      ],
    );
  }
}

class _CancelSheet extends ConsumerStatefulWidget {
  const _CancelSheet({required this.orderId, required this.expected});

  final String orderId;
  final OrderActionDtoExpectedStatus expected;

  @override
  ConsumerState<_CancelSheet> createState() => _CancelSheetState();
}

class _CancelSheetState extends ConsumerState<_CancelSheet> {
  bool _busy = false;
  String? _error;

  Future<void> _confirm() async {
    if (_busy) return;
    final s = AppStrings.of(context);
    final key = ref.read(_cancelKeysProvider).putIfAbsent((
      widget.orderId,
      widget.expected,
    ), newRequestId);
    // A route change can take the sheet away; the order must still be read again.
    final providers = ProviderScope.containerOf(context, listen: false);
    final refused = ref.read(refusedCancellationsProvider.notifier);
    final orderId = widget.orderId;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref
          .read(orderRepositoryProvider)
          .cancel(
            orderId: widget.orderId,
            expectedStatus: widget.expected,
            idempotencyKey: key,
          );
    } catch (error) {
      final failure = toApiFailure(error);
      // The order moved on (the store accepted it, or it ended). Anything else can be retried.
      final moved =
          failure is ServerRejection &&
              const {
                'ORDER_STATE_CONFLICT',
                'ORDER_ACTION_NOT_ALLOWED',
                'CANCELLATION_DEADLINE_PASSED',
                'DELIVERY_ALREADY_PICKED_UP',
              }.contains(failure.code)
          ? failure.code
          : null;
      if (moved == null) {
        if (!mounted) return;
        setState(() {
          _busy = false;
          _error = failureMessage(error, s);
        });
        return;
      }
      refused.add(orderId, moved);
    }
    // What the order is now comes from the server, after success and after a refusal alike.
    providers
      ..invalidate(orderProvider(orderId))
      ..invalidate(ordersProvider);
    if (!mounted) return;
    Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final theme = Theme.of(context);
    return PopScope(
      canPop: !_busy,
      child: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(s.cancelOrderTitle, style: theme.textTheme.titleLarge),
              const SizedBox(height: 8),
              Text(s.cancelOrderNoFee),
              if (_error != null) ...[
                const SizedBox(height: 8),
                Text(_error!, style: TextStyle(color: theme.colorScheme.error)),
              ],
              const SizedBox(height: 24),
              FilledButton(
                key: const Key('cancel-confirm'),
                onPressed: _busy ? null : _confirm,
                child: _busy
                    ? const SizedBox.square(
                        dimension: 20,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : Text(s.cancelOrderConfirm),
              ),
              TextButton(
                key: const Key('cancel-keep'),
                onPressed: _busy ? null : () => Navigator.of(context).pop(),
                child: Text(s.keepOrder),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
