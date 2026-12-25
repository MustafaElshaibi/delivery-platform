import 'dart:async';

import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/formatting.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/l10n/localized.dart';
import '../../core/routing/gate.dart';
import '../shop_providers.dart';
import 'reorder_strings.dart';

/// "Order again" on a finished order (T-MOBILE-011). The server fills the cart at today's
/// prices; this says what it left out, reduced or priced differently before the customer goes on.
class ReorderButton extends ConsumerStatefulWidget {
  const ReorderButton({super.key, required this.orderId});

  final String orderId;

  @override
  ConsumerState<ReorderButton> createState() => _ReorderButtonState();
}

class _ReorderButtonState extends ConsumerState<ReorderButton> {
  bool _busy = false;

  Future<void> _reorder({bool replaceCart = false}) async {
    final s = AppStrings.of(context);
    final r = ReorderStrings.of(context);
    final messenger = ScaffoldMessenger.of(context);
    setState(() => _busy = true);
    try {
      final result = await ref
          .read(cartProvider.notifier)
          .reorder(widget.orderId, replaceCart: replaceCart);
      if (!mounted) return;
      if (result.filled &&
          result.changes.isEmpty &&
          result.priceChanges.isEmpty) {
        messenger.showSnackBar(SnackBar(content: Text(r.added)));
        unawaited(context.push(Routes.cart));
        return;
      }
      await _report(result);
    } on ServerRejection catch (e) {
      final asks =
          e.code == 'CART_NOT_EMPTY' || e.code == 'CART_STORE_MISMATCH';
      if (asks && !replaceCart && mounted) {
        if (await _confirmReplace() && mounted) {
          return _reorder(replaceCart: true);
        }
      } else {
        messenger.showSnackBar(
          SnackBar(
            content: Text(
              e.code == 'STORE_NOT_FOUND' ? r.storeGone : failureMessage(e, s),
            ),
          ),
        );
      }
    } catch (error) {
      messenger.showSnackBar(SnackBar(content: Text(failureMessage(error, s))));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<bool> _confirmReplace() async {
    final s = AppStrings.of(context);
    final r = ReorderStrings.of(context);
    final answer = await showDialog<bool>(
      context: context,
      builder: (dialog) => AlertDialog(
        title: Text(s.replaceCartTitle),
        content: Text(r.replaceBody),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialog, false),
            child: Text(s.cancel),
          ),
          FilledButton(
            key: const Key('reorder-replace'),
            onPressed: () => Navigator.pop(dialog, true),
            child: Text(s.replaceCartConfirm),
          ),
        ],
      ),
    );
    return answer ?? false;
  }

  Future<void> _report(ReorderDto result) async {
    // Only for the currency's decimals; without it amounts are not shown, never guessed.
    PublicStoreDto? store;
    if (result.priceChanges.isNotEmpty) {
      try {
        store = await ref.read(storeProvider(result.storeId).future);
      } catch (_) {
        store = null;
      }
    }
    if (!mounted) return;
    final viewCart = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      builder: (_) => ReorderReport(result: result, store: store),
    );
    if ((viewCart ?? false) && mounted) unawaited(context.push(Routes.cart));
  }

  @override
  Widget build(BuildContext context) => FilledButton.icon(
    key: const Key('order-again'),
    onPressed: _busy ? null : _reorder,
    icon: const Icon(Icons.replay_rounded),
    label: Text(ReorderStrings.of(context).button),
  );
}

/// What did not come into the cart as it was.
class ReorderReport extends StatelessWidget {
  const ReorderReport({super.key, required this.result, this.store});

  final ReorderDto result;
  final PublicStoreDto? store;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final r = ReorderStrings.of(context);
    final theme = Theme.of(context);
    final currency = store?.currency;

    String item(String name, String? nameAr, String? variant) =>
        [localizedName(s, name, nameAr), ?variant].join(' · ');

    String why(ReorderChangeDto c) => switch (c.reason) {
      ReorderChangeDtoReason.removed => r.removed,
      ReorderChangeDtoReason.optionGone => r.optionGone,
      ReorderChangeDtoReason.optionsChanged => r.optionsChanged,
      ReorderChangeDtoReason.prescription => r.prescription,
      ReorderChangeDtoReason.stock =>
        c.addedQuantity == 0
            ? r.outOfStock
            : r.reduced(c.addedQuantity.toInt(), c.orderedQuantity.toInt()),
      // A reason this version of the app does not know yet.
      _ => r.unavailable,
    };

    Widget line(String title, String detail) => Padding(
      padding: const EdgeInsets.only(bottom: WasselSpace.s3),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(title, style: theme.textTheme.titleSmall),
          Text(
            detail,
            style: theme.textTheme.bodySmall?.copyWith(
              color: theme.colorScheme.onSurfaceVariant,
            ),
          ),
        ],
      ),
    );

    Widget heading(String text) => Padding(
      padding: const EdgeInsets.only(bottom: WasselSpace.s3),
      child: Semantics(
        header: true,
        child: Text(text, style: theme.textTheme.titleLarge),
      ),
    );

    return SingleChildScrollView(
      key: const Key('reorder-report'),
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (!result.filled) ...[
            Notice(message: r.nothing),
            const SizedBox(height: WasselSpace.s4),
          ],
          if (result.changes.isNotEmpty) ...[
            heading(r.title),
            for (final c in result.changes)
              line(item(c.productName, c.productNameAr, c.variantName), why(c)),
          ],
          if (result.priceChanges.isNotEmpty) ...[
            heading(r.priceTitle),
            for (final p in result.priceChanges)
              line(
                item(p.productName, p.productNameAr, p.variantName),
                currency == null
                    ? r.priceInCart
                    : r.priceChange(
                        formatMoney(
                          p.oldUnitPriceMinor,
                          exponent: currency.exponent.toInt(),
                          currency: result.currency,
                        ),
                        formatMoney(
                          p.newUnitPriceMinor,
                          exponent: currency.exponent.toInt(),
                          currency: result.currency,
                        ),
                      ),
              ),
          ],
          const SizedBox(height: WasselSpace.s2),
          if (result.filled)
            FilledButton(
              key: const Key('reorder-view-cart'),
              onPressed: () => Navigator.pop(context, true),
              child: Text(r.viewCart),
            )
          else
            OutlinedButton(
              onPressed: () => Navigator.pop(context, false),
              child: Text(r.close),
            ),
        ],
      ),
    );
  }
}
