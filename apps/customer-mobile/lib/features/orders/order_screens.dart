import 'package:dp_api_client/dp_api_client.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart' show RealtimeStatus;
import 'package:dp_mobile_core/formatting.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/l10n/localized.dart';
import '../../core/providers.dart';
import '../../core/routing/gate.dart';
import '../../shared/widgets/async_view.dart';
import '../reviews/review_section.dart';
import '../shop_providers.dart';
import '../support/support_pages.dart';
import 'amendment_card.dart';
import 'cancel_order.dart';
import 'delivery_pin.dart';
import 'order_tracking.dart';

final orderProvider = FutureProvider.family<OrderDto, String>(
  (ref, orderId) => ref.watch(orderRepositoryProvider).order(orderId),
  retry: noRetry,
);

final ordersProvider = FutureProvider<List<OrderSummaryDto>>(
  (ref) => ref.watch(orderRepositoryProvider).orders(),
  retry: noRetry,
);

/// Live events that change what an order screen shows.
const _orderEvents = {'order.status_changed', 'delivery.status_changed'};

/// One order as the server reports it, kept current (T-MOBILE-004): a live event for this order
/// refetches it, and so does a reconnect (missed events are never replayed, plan §19.4).
/// Pull-to-refresh stays.
class OrderScreen extends ConsumerWidget {
  const OrderScreen({super.key, required this.orderId});

  final String orderId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context);
    ref.listen(realtimeMessagesProvider, (_, next) {
      final m = next.value;
      if (m != null &&
          _orderEvents.contains(m.event) &&
          m.payload['orderId'] == orderId) {
        ref.invalidate(orderProvider(orderId));
        ref.invalidate(deliveryPinProvider(orderId));
      }
    });
    ref.listen(realtimeStatusProvider, (previous, next) {
      if (next.value == RealtimeStatus.live &&
          previous?.value != RealtimeStatus.live) {
        ref.invalidate(orderProvider(orderId));
        ref.invalidate(deliveryPinProvider(orderId));
      }
    });
    return Scaffold(
      appBar: AppBar(title: Text(s.orderTitle)),
      body: AsyncView(
        value: ref.watch(orderProvider(orderId)),
        onRetry: () => ref.invalidate(orderProvider(orderId)),
        data: (order) {
          final store = ref.watch(storeProvider(order.storeId)).value;
          String money(String minor) => store == null
              ? ''
              : formatMoney(
                  minor,
                  exponent: store.currency.exponent.toInt(),
                  currency: order.currency,
                );
          final theme = Theme.of(context);
          final pending = order.pendingAmendment;
          final closed = ref.watch(closedAmendmentsProvider);
          // "Decline" in the card cancels the order, so the ordinary button would only be a
          // second way to do the same next to it. It stays whenever the card cannot be answered.
          final answerable =
              pending != null && store != null && !closed.contains(pending.id);
          final ended = s.closedReason(order.closedReason);
          return RefreshIndicator(
            onRefresh: () => ref.refresh(orderProvider(orderId).future),
            child: ListView(
              padding: const EdgeInsets.all(16),
              children: [
                AmendmentRefusedNotice(orderId: orderId),
                if (pending != null)
                  AmendmentCard(
                    key: ValueKey('amendment-${pending.id}'),
                    order: order,
                  ),
                if (order.status == OrderDtoStatus.placed)
                  Text(
                    s.orderPlacedTitle,
                    style: theme.textTheme.headlineSmall,
                  ),
                const SizedBox(height: 4),
                Text(
                  s.orderStatus(order.customerStatus),
                  style: theme.textTheme.titleMedium,
                ),
                if (ended != null) ...[
                  const SizedBox(height: 4),
                  Text(ended, key: const Key('order-closed-reason')),
                ],
                const SizedBox(height: 4),
                Text(order.storeName),
                Text('${s.deliverTo}: ${order.address.label}'),
                if (deliveryInProgress(order.deliveryStatus))
                  DeliveryPinCard(orderId: orderId),
                if (trackingPossible(order.deliveryStatus))
                  TrackingSection(
                    orderId: orderId,
                    deliveryStatus: order.deliveryStatus!,
                  ),
                const Divider(height: 24),
                for (final item in order.items)
                  ListTile(
                    contentPadding: EdgeInsets.zero,
                    title: Text(
                      '${item.quantity.toInt()} × ${localizedName(s, item.productName, item.productNameAr)}',
                    ),
                    subtitle: item.options.isEmpty && item.variantName == null
                        ? null
                        : Text(
                            [
                              if (item.variantName != null) item.variantName!,
                              ...item.options.map((o) => o.name),
                            ].join(' · '),
                          ),
                    trailing: Text(money(item.lineTotalMinor)),
                  ),
                const Divider(height: 24),
                // Every part of the server's total that is not zero.
                _AmountRow(s.subtotal, money(order.totals.itemsSubtotalMinor)),
                for (final (label, minor) in [
                  if (order.discount case final discount?)
                    (
                      s.discountNamed(
                        localizedName(s, discount.label, discount.labelAr),
                      ),
                      '-${discount.amountMinor}',
                    )
                  else
                    (s.discount, '-${order.totals.discountMinor}'),
                  (s.deliveryFee, order.totals.deliveryFeeMinor),
                  (s.serviceFee, order.totals.serviceFeeMinor),
                  (s.tax, order.totals.taxMinor),
                  (s.cashRounding, order.totals.cashRoundingMinor),
                ])
                  if (BigInt.parse(minor) != BigInt.zero)
                    _AmountRow(label, money(minor)),
                _AmountRow(
                  s.total,
                  money(order.totals.payableMinor),
                  style: theme.textTheme.titleMedium,
                ),
                Text(s.payCash),
                OrderCancelSection(order: order, offer: !answerable),
                OrderSupportButton(orderId: orderId),
                if ((order.review?.canReview ?? false) ||
                    (order.review?.reviewed ?? false)) ...[
                  const SizedBox(height: 16),
                  OrderReviewSection(orderId: orderId, storeId: order.storeId),
                ],
                const SizedBox(height: 24),
                OutlinedButton(
                  onPressed: () => context.go(Routes.home),
                  child: Text(s.backHome),
                ),
              ],
            ),
          );
        },
      ),
    );
  }
}

class _AmountRow extends StatelessWidget {
  const _AmountRow(this.label, this.amount, {this.style});

  final String label;
  final String amount;
  final TextStyle? style;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 2),
    // With large text the amount moves under its label instead of overflowing.
    child: SizedBox(
      width: double.infinity,
      child: Wrap(
        alignment: WrapAlignment.spaceBetween,
        spacing: 8,
        children: [
          Text(label, style: style),
          Text(amount, style: style),
        ],
      ),
    ),
  );
}

class OrdersScreen extends ConsumerWidget {
  const OrdersScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    ref.listen(realtimeMessagesProvider, (_, next) {
      final m = next.value;
      if (m != null && _orderEvents.contains(m.event)) {
        ref.invalidate(ordersProvider);
      }
    });
    ref.listen(realtimeStatusProvider, (previous, next) {
      if (next.value == RealtimeStatus.live &&
          previous?.value != RealtimeStatus.live) {
        ref.invalidate(ordersProvider);
      }
    });
    final s = AppStrings.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(s.myOrders)),
      body: AsyncView(
        value: ref.watch(ordersProvider),
        onRetry: () => ref.invalidate(ordersProvider),
        data: (orders) => orders.isEmpty
            ? EmptyPanel(message: s.noOrders)
            : RefreshIndicator(
                onRefresh: () => ref.refresh(ordersProvider.future),
                child: ListView.separated(
                  itemCount: orders.length,
                  separatorBuilder: (_, _) => const Divider(height: 1),
                  itemBuilder: (_, i) {
                    final o = orders[i];
                    final waits = o.customerStatus == actionRequired;
                    return ListTile(
                      key: Key('order-row-${o.id}'),
                      leading: waits
                          ? Icon(
                              Icons.error_outline,
                              key: const Key('order-action-required'),
                              color: Theme.of(context).colorScheme.error,
                            )
                          : null,
                      title: Text(o.storeName),
                      subtitle: Text(
                        s.orderStatus(o.customerStatus),
                        style: waits
                            ? const TextStyle(fontWeight: FontWeight.bold)
                            : null,
                      ),
                      trailing: const Icon(Icons.chevron_right),
                      onTap: () => context.push(Routes.order(o.id)),
                    );
                  },
                ),
              ),
      ),
    );
  }
}
