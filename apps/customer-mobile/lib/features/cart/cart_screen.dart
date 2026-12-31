import 'package:dp_api_client/dp_api_client.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/formatting.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/l10n/localized.dart';
import '../../core/routing/gate.dart';
import '../../shared/widgets/async_view.dart';
import '../../shared/widgets/ui.dart';
import '../stores/store_pictures.dart';
import '../shop_providers.dart';

/// The cart as the server holds it: items, availability and unit prices. No totals here; the
/// server's quote at checkout is the only place amounts are added up (plan §19.4).
class CartScreen extends ConsumerStatefulWidget {
  const CartScreen({super.key});

  @override
  ConsumerState<CartScreen> createState() => _CartScreenState();
}

class _CartScreenState extends ConsumerState<CartScreen> {
  bool _busy = false;

  Future<void> _change(Future<void> Function() action) async {
    final messenger = ScaffoldMessenger.of(context);
    final s = AppStrings.of(context);
    setState(() => _busy = true);
    try {
      await action();
    } catch (error) {
      messenger.showSnackBar(SnackBar(content: Text(failureMessage(error, s))));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final cart = ref.watch(cartProvider);
    final controller = ref.read(cartProvider.notifier);
    return Scaffold(
      appBar: AppBar(
        title: Text(s.cartTitle),
        actions: [
          if (cart.value?.items.isNotEmpty ?? false)
            TextButton(
              onPressed: _busy ? null : () => _change(controller.clear),
              child: Text(s.clearCart),
            ),
        ],
      ),
      body: AsyncView(
        value: cart,
        onRetry: () => ref.invalidate(cartProvider),
        data: (cart) {
          if (cart.items.isEmpty) {
            return EmptyPanel(
              picture: const Bag3D(),
              message: s.cartEmpty,
              action: FilledButton(
                onPressed: () => context.go(Routes.home),
                child: Text(s.browseStores),
              ),
            );
          }
          final store = cart.storeId == null
              ? null
              : ref.watch(storeProvider(cart.storeId!)).value;
          final ready = cart.items.every((i) => i.available);
          return Column(
            children: [
              Expanded(
                child: ListView(
                  padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
                  children: [
                    if (store != null) ...[
                      Row(
                        children: [
                          StoreLogo(
                            url: store.logoUrl,
                            iconKey: store.type.icon.toJson(),
                            size: 44,
                          ),
                          const SizedBox(width: WasselSpace.s3),
                          Expanded(
                            child: Text(
                              localizedName(s, store.name, store.nameAr),
                              style: Theme.of(context).textTheme.titleMedium,
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: WasselSpace.s4),
                    ],
                    for (final item in cart.items)
                      Padding(
                        padding: const EdgeInsets.only(bottom: WasselSpace.s3),
                        child: _CartLine(
                          item: item,
                          store: store,
                          busy: _busy,
                          onQuantity: (q) =>
                              _change(() => controller.setQuantity(item.id, q)),
                          onRemove: () =>
                              _change(() => controller.remove(item.id)),
                        ),
                      ),
                  ],
                ),
              ),
              ActionBar(
                children: [
                  Text(
                    s.pricesAtCheckout,
                    textAlign: TextAlign.center,
                    style: Theme.of(context).textTheme.bodySmall?.copyWith(
                      color: Theme.of(context).colorScheme.onSurfaceVariant,
                    ),
                  ),
                  const SizedBox(height: WasselSpace.s2),
                  FilledButton(
                    key: const Key('checkout'),
                    onPressed: _busy || !ready
                        ? null
                        : () => context.push(Routes.checkout),
                    child: Text(s.goToCheckout),
                  ),
                ],
              ),
            ],
          );
        },
      ),
    );
  }
}

class _CartLine extends StatelessWidget {
  const _CartLine({
    required this.item,
    required this.store,
    required this.busy,
    required this.onQuantity,
    required this.onRemove,
  });

  final CartItemDto item;
  final PublicStoreDto? store;
  final bool busy;
  final ValueChanged<int> onQuantity;
  final VoidCallback onRemove;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final unit = item.unitPriceMinor;
    final store = this.store;
    final theme = Theme.of(context);
    final choices = [
      if (item.variantName != null) item.variantName!,
      ...item.options.map((o) => o.name),
    ];
    final quantity = item.quantity.toInt();
    return Panel(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            item.productName ?? s.unavailable,
            style: theme.textTheme.titleMedium,
          ),
          if (choices.isNotEmpty)
            Text(
              choices.join(' · '),
              style: theme.textTheme.bodySmall?.copyWith(
                color: theme.colorScheme.onSurfaceVariant,
              ),
            ),
          const SizedBox(height: WasselSpace.s2),
          Row(
            children: [
              Expanded(
                child: !item.available
                    ? Align(
                        alignment: AlignmentDirectional.centerStart,
                        child: StatusPill(
                          label:
                              item.unavailableReason == 'PRESCRIPTION_REQUIRED'
                              ? s.prescriptionNotSold
                              : s.itemUnavailable,
                          tone: Tone.bad,
                        ),
                      )
                    : unit != null && store != null
                    ? Text(
                        formatMoney(
                          unit,
                          exponent: store.currency.exponent.toInt(),
                          currency: store.currency.code,
                        ),
                        style: theme.textTheme.titleSmall?.copyWith(
                          color: theme.colorScheme.primary,
                        ),
                      )
                    : const SizedBox.shrink(),
              ),
              if (item.available)
                QuantityStepper(
                  quantity: quantity,
                  removes: quantity == 1,
                  onLess: busy ? null : () => onQuantity(quantity - 1),
                  onMore: busy || quantity >= 99
                      ? null
                      : () => onQuantity(quantity + 1),
                )
              else
                TextButton(
                  onPressed: busy ? null : onRemove,
                  child: Text(s.remove),
                ),
            ],
          ),
        ],
      ),
    );
  }
}
