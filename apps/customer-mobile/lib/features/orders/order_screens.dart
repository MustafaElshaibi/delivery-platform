import 'package:dp_api_client/dp_api_client.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart' show RealtimeStatus;
import 'package:dp_mobile_core/formatting.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/l10n/localized.dart';
import '../../core/providers.dart';
import '../../core/routing/gate.dart';
import '../../shared/widgets/async_view.dart';
import '../../shared/widgets/ui.dart';
import '../later/later_strings.dart';
import '../later/order_window_card.dart';
import '../reviews/review_section.dart';
import '../shop_providers.dart';
import '../support/support_pages.dart';
import 'amendment_card.dart';
import 'cancel_order.dart';
import 'cash_answer_card.dart';
import 'delivery_pin.dart';
import 'order_progress.dart';
import 'order_tracking.dart';
import 'reorder_button.dart';
import 'seller_line.dart';

final orderProvider = FutureProvider.family<OrderDto, String>(
  (ref, orderId) => ref.watch(orderRepositoryProvider).order(orderId),
  retry: noRetry,
);

final ordersProvider = FutureProvider<List<OrderSummaryDto>>(
  (ref) => ref.watch(orderRepositoryProvider).orders(),
  retry: noRetry,
);

/// The statuses of an order that has ended, which can be ordered again (T-MOBILE-011).
final _finished = <OrderDtoStatus>{
  OrderDtoStatus.completed,
  OrderDtoStatus.cancelled,
  OrderDtoStatus.rejected,
  OrderDtoStatus.expired,
  OrderDtoStatus.fulfillmentFailed,
};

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
          const gap = SizedBox(height: WasselSpace.s3);
          return RefreshIndicator(
            onRefresh: () => ref.refresh(orderProvider(orderId).future),
            child: SingleChildScrollView(
              physics: const AlwaysScrollableScrollPhysics(),
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(
                    s.orderNumber(orderRef(order.orderNumber)),
                    key: const Key('order-number'),
                    style: theme.textTheme.titleMedium,
                  ),
                  gap,
                  AmendmentRefusedNotice(orderId: orderId),
                  if (pending != null)
                    AmendmentCard(
                      key: ValueKey('amendment-${pending.id}'),
                      order: order,
                    ),
                  if (order.status == OrderDtoStatus.placed) ...[
                    Text(
                      s.orderPlacedTitle,
                      style: theme.textTheme.headlineSmall,
                    ),
                    gap,
                  ],
                  OrderProgress(
                    customerStatus: order.customerStatus,
                    label: orderStatusText(
                      s,
                      order.customerStatus,
                      localDate: order.deliveryWindow?.localDate,
                      localStart: order.deliveryWindow?.localStart,
                      localEnd: order.deliveryWindow?.localEnd,
                    ),
                  ),
                  OrderWindowCard(order: order),
                  OrderSellerAndReceipt(order: order),
                  if (ended != null)
                    Padding(
                      padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
                      child: Text(ended, key: const Key('order-closed-reason')),
                    ),
                  OrderCashSection(order: order),
                  if (deliveryInProgress(order.deliveryStatus))
                    DeliveryPinCard(orderId: orderId),
                  if (trackingPossible(order.deliveryStatus))
                    TrackingSection(
                      orderId: orderId,
                      deliveryStatus: order.deliveryStatus!,
                    ),
                  if ((order.review?.canReview ?? false) ||
                      (order.review?.reviewed ?? false)) ...[
                    gap,
                    Panel(
                      child: OrderReviewSection(
                        orderId: orderId,
                        storeId: order.storeId,
                      ),
                    ),
                  ],
                  gap,
                  Panel(
                    child: Column(
                      children: [
                        _Place(
                          icon: Icons.storefront_rounded,
                          text: order.storeName,
                        ),
                        const SizedBox(height: WasselSpace.s3),
                        _Place(
                          icon: Icons.place_rounded,
                          text: '${s.deliverTo}: ${order.address.label}',
                        ),
                        for (final i in order.address.deliveryInstructions)
                          if (s.deliveryInstruction(i.toJson())
                              case final text?) ...[
                            const SizedBox(height: WasselSpace.s3),
                            _Place(
                              icon: Icons.chat_bubble_outline_rounded,
                              text: text,
                            ),
                          ],
                      ],
                    ),
                  ),
                  gap,
                  Panel(
                    title: s.orderItems,
                    child: Column(
                      children: [
                        for (final item in order.items)
                          OrderLine(
                            quantity: item.quantity.toInt(),
                            name: localizedName(
                              s,
                              item.productName,
                              item.productNameAr,
                            ),
                            choices: [
                              if (item.variantName != null) item.variantName!,
                              ...item.options.map((o) => o.name),
                            ],
                            amount: money(item.lineTotalMinor),
                          ),
                        const Divider(height: 24),
                        // Every part of the server's total that is not zero.
                        _AmountRow(
                          s.subtotal,
                          money(order.totals.itemsSubtotalMinor),
                        ),
                        for (final (label, minor) in [
                          if (order.discount case final discount?)
                            (
                              s.discountNamed(
                                localizedName(
                                  s,
                                  discount.label,
                                  discount.labelAr,
                                ),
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
                        const SizedBox(height: WasselSpace.s1),
                        _AmountRow(
                          s.total,
                          money(order.totals.payableMinor),
                          style: theme.textTheme.titleMedium,
                        ),
                        const SizedBox(height: WasselSpace.s1),
                        Align(
                          alignment: AlignmentDirectional.centerStart,
                          child: Text(
                            s.payCash,
                            style: theme.textTheme.bodySmall?.copyWith(
                              color: theme.colorScheme.onSurfaceVariant,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                  OrderCancelSection(order: order, offer: !answerable),
                  gap,
                  if (_finished.contains(order.status)) ...[
                    ReorderButton(orderId: orderId),
                    const SizedBox(height: WasselSpace.s2),
                  ],
                  OrderSupportButton(orderId: orderId),
                  const SizedBox(height: WasselSpace.s2),
                  OutlinedButton(
                    onPressed: () => context.go(Routes.home),
                    child: Text(s.backHome),
                  ),
                ],
              ),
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
                  padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
                  itemCount: orders.length,
                  separatorBuilder: (_, _) =>
                      const SizedBox(height: WasselSpace.s3),
                  itemBuilder: (_, i) => _OrderCard(order: orders[i]),
                ),
              ),
      ),
    );
  }
}

class _Place extends StatelessWidget {
  const _Place({required this.icon, required this.text});

  final IconData icon;
  final String text;

  @override
  Widget build(BuildContext context) => Row(
    children: [
      Icon(icon, size: 22, color: Theme.of(context).colorScheme.primary),
      const SizedBox(width: WasselSpace.s3),
      Expanded(child: Text(text)),
    ],
  );
}

class _OrderCard extends StatelessWidget {
  const _OrderCard({required this.order});

  final OrderSummaryDto order;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final theme = Theme.of(context);
    final loc = MaterialLocalizations.of(context);
    final at = order.createdAt.toLocal();
    final waits = order.customerStatus == actionRequired;
    return Card(
      key: Key('order-row-${order.id}'),
      margin: EdgeInsets.zero,
      child: InkWell(
        onTap: () => context.push(Routes.order(order.id)),
        child: Padding(
          padding: const EdgeInsets.all(WasselSpace.s4),
          child: Row(
            children: [
              if (waits) ...[
                Icon(
                  Icons.error_rounded,
                  key: const Key('order-action-required'),
                  color: toneColors(context, Tone.waiting).foreground,
                ),
                const SizedBox(width: WasselSpace.s3),
              ],
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(order.storeName, style: theme.textTheme.titleMedium),
                    Text(
                      s.orderNumber(orderRef(order.orderNumber)),
                      style: theme.textTheme.bodyMedium,
                    ),
                    Text(
                      '${loc.formatMediumDate(at)} · ${loc.formatTimeOfDay(TimeOfDay.fromDateTime(at))}',
                      style: theme.textTheme.bodySmall?.copyWith(
                        color: theme.colorScheme.onSurfaceVariant,
                      ),
                    ),
                    const SizedBox(height: WasselSpace.s2),
                    StatusPill(
                      label: orderStatusText(
                        s,
                        order.customerStatus,
                        localDate: order.deliveryWindow?.localDate,
                        localStart: order.deliveryWindow?.localStart,
                        localEnd: order.deliveryWindow?.localEnd,
                      ),
                      tone: orderTone(order.customerStatus),
                    ),
                    // A scheduled order's status already says when.
                    if (order.deliveryWindow case final window?
                        when order.customerStatus != 'SCHEDULED')
                      if (storeWindow(
                            localDate: window.localDate,
                            localStart: window.localStart,
                            localEnd: window.localEnd,
                            languageCode: s.locale.languageCode,
                          )
                          case final text?)
                        Text(
                          LaterStrings.of(s.locale.languageCode).forTime(text),
                          style: theme.textTheme.bodySmall,
                        ),
                  ],
                ),
              ),
              const Icon(Icons.chevron_right),
            ],
          ),
        ),
      ),
    );
  }
}
