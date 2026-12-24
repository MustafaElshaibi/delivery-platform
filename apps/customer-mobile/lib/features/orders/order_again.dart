import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart' show ServerRejection;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/l10n/localized.dart';
import '../../core/routing/gate.dart';
import '../shop_providers.dart';

/// Statuses after which an order can be asked for again (T-MOBILE-011). While one is on its way
/// the button would invite a second order by mistake.
const endedOrderStatuses = {
  'COMPLETED',
  'CANCELLED',
  'REJECTED',
  'EXPIRED',
  'FULFILLMENT_FAILED',
};

/// Fills the cart from a past order and opens it. The server decides what can still be sold and
/// at what price; what it left out is named before the cart opens.
class OrderAgainButton extends ConsumerStatefulWidget {
  const OrderAgainButton({
    super.key,
    required this.orderId,
    this.prominent = false,
  });

  final String orderId;
  final bool prominent;

  @override
  ConsumerState<OrderAgainButton> createState() => _OrderAgainButtonState();
}

class _OrderAgainButtonState extends ConsumerState<OrderAgainButton> {
  bool _busy = false;

  Future<void> _start() async {
    setState(() => _busy = true);
    try {
      await _fill();
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _fill({bool replaceCart = false}) async {
    final s = AppStrings.of(context);
    final messenger = ScaffoldMessenger.of(context);
    final List<SkippedLineDto> skipped;
    try {
      skipped = await ref
          .read(cartProvider.notifier)
          .orderAgain(widget.orderId, replaceCart: replaceCart);
    } catch (error) {
      final cartInUse =
          error is ServerRejection && error.code == 'CART_NOT_EMPTY';
      if (!cartInUse || replaceCart) {
        messenger.showSnackBar(
          SnackBar(content: Text(failureMessage(error, s))),
        );
      } else if (mounted && await _confirmReplace(s) && mounted) {
        await _fill(replaceCart: true);
      }
      return;
    }
    if (!mounted) return;
    if (skipped.isNotEmpty) await _tellSkipped(s, skipped);
    if (mounted) await context.push(Routes.cart);
  }

  Future<bool> _confirmReplace(AppStrings s) async =>
      await showDialog<bool>(
        context: context,
        builder: (dialog) => AlertDialog(
          title: Text(s.replaceCartTitle),
          content: Text(s.againReplaceBody),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialog, false),
              child: Text(s.cancel),
            ),
            FilledButton(
              key: const Key('again-replace'),
              onPressed: () => Navigator.pop(dialog, true),
              child: Text(s.replaceCartConfirm),
            ),
          ],
        ),
      ) ??
      false;

  Future<void> _tellSkipped(AppStrings s, List<SkippedLineDto> skipped) =>
      showDialog<void>(
        context: context,
        builder: (dialog) => AlertDialog(
          title: Text(s.againSkippedTitle),
          scrollable: true,
          content: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              for (final line in skipped)
                Padding(
                  padding: const EdgeInsets.only(bottom: WasselSpace.s3),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        [
                          localizedName(
                            s,
                            line.productName,
                            line.productNameAr,
                          ),
                          ?line.variantName,
                        ].join(' · '),
                        style: Theme.of(dialog).textTheme.titleSmall,
                      ),
                      Text(s.againSkippedReason(line.reason.toJson())),
                    ],
                  ),
                ),
              Text(s.againRest),
            ],
          ),
          actions: [
            FilledButton(
              key: const Key('again-open-cart'),
              onPressed: () => Navigator.pop(dialog),
              child: Text(s.againOpenCart),
            ),
          ],
        ),
      );

  @override
  Widget build(BuildContext context) {
    final label = Text(AppStrings.of(context).orderAgain);
    const icon = Icon(Icons.replay_rounded);
    final onPressed = _busy ? null : _start;
    final key = Key('order-again-${widget.orderId}');
    return widget.prominent
        ? FilledButton.icon(
            key: key,
            onPressed: onPressed,
            icon: icon,
            label: label,
          )
        : OutlinedButton.icon(
            key: key,
            onPressed: onPressed,
            icon: icon,
            label: label,
          );
  }
}
