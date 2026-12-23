import 'package:dp_api_client/dp_api_client.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:dp_mobile_core/formatting.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/routing/gate.dart';
import '../../shared/widgets/async_view.dart';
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
                child: ListView.separated(
                  itemCount: cart.items.length,
                  separatorBuilder: (_, _) => const Divider(height: 1),
                  itemBuilder: (_, i) => _CartLine(
                    item: cart.items[i],
                    store: store,
                    busy: _busy,
                    onQuantity: (q) => _change(
                      () => controller.setQuantity(cart.items[i].id, q),
                    ),
                    onRemove: () =>
                        _change(() => controller.remove(cart.items[i].id)),
                  ),
                ),
              ),
              SafeArea(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Text(s.pricesAtCheckout, textAlign: TextAlign.center),
                      const SizedBox(height: 8),
                      FilledButton(
                        key: const Key('checkout'),
                        onPressed: _busy || !ready
                            ? null
                            : () => context.push(Routes.checkout),
                        child: Text(s.goToCheckout),
                      ),
                    ],
                  ),
                ),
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
    final details = [
      if (item.variantName != null) item.variantName!,
      ...item.options.map((o) => o.name),
      if (!item.available)
        item.unavailableReason == 'PRESCRIPTION_REQUIRED'
            ? s.prescriptionNotSold
            : s.itemUnavailable,
      if (item.available && unit != null && store != null)
        formatMoney(
          unit,
          exponent: store.currency.exponent.toInt(),
          currency: store.currency.code,
        ),
    ];
    final quantity = item.quantity.toInt();
    return ListTile(
      title: Text(item.productName ?? s.unavailable),
      subtitle: Text(details.join(' · ')),
      trailing: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (item.available) ...[
            IconButton(
              tooltip: s.remove,
              onPressed: busy ? null : () => onQuantity(quantity - 1),
              icon: const Icon(Icons.remove_circle_outline),
            ),
            Text('$quantity'),
            IconButton(
              onPressed: busy || quantity >= 99
                  ? null
                  : () => onQuantity(quantity + 1),
              icon: const Icon(Icons.add_circle_outline),
            ),
          ] else
            TextButton(
              onPressed: busy ? null : onRemove,
              child: Text(s.remove),
            ),
        ],
      ),
    );
  }
}
