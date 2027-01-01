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
import '../later/order_window_card.dart';
import '../payment/order_payment_card.dart';
import '../payment/payment_strings.dart';
import '../reviews/review_section.dart';
import '../shop_providers.dart';
import '../support/support_pages.dart';
import 'amendment_card.dart';
import 'cancel_order.dart';
import 'cash_answer_card.dart';
import 'claim_repository.dart';
import 'claim_section.dart';
import 'delivery_pin.dart';
import 'order_courier.dart';
import 'order_list.dart';
import 'arrival_time.dart';
import 'order_progress.dart';
import 'order_tracking.dart';
import 'order_updates.dart';
import 'receipt_strings.dart';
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
        ref.invalidate(orderCourierProvider(orderId));
      }
    });
    ref.listen(realtimeStatusProvider, (previous, next) {
      if (next.value == RealtimeStatus.live &&
          previous?.value != RealtimeStatus.live) {
        ref.invalidate(orderProvider(orderId));
        ref.invalidate(deliveryPinProvider(orderId));
        ref.invalidate(orderCourierProvider(orderId));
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
            onRefresh: () {
              ref.invalidate(orderCourierProvider(orderId));
              ref.invalidate(orderClaimsProvider(orderId));
              return ref.refresh(orderProvider(orderId).future);
            },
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
                  _Journey(key: ValueKey(orderId), order: order),
                  if (order.paymentMethod == OrderDtoPaymentMethod.online &&
                      order.status == OrderDtoStatus.awaitingPayment)
                    OrderPaymentCard(orderId: orderId),
                  OrderWindowCard(order: order),
                  OrderSellerAndReceipt(order: order),
                  if (ended != null)
                    Padding(
                      padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
                      child: Text(ended, key: const Key('order-closed-reason')),
                    ),
                  OrderCashSection(order: order),
                  if (order.status == OrderDtoStatus.completed)
                    OrderClaimsSection(order: order),
                  if (deliveryInProgress(order.deliveryStatus)) ...[
                    OrderCourierCard(orderId: orderId),
                    DeliveryPinCard(orderId: orderId),
                  ],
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
                          // "To pay" only while it is.
                          _settled(order)
                              ? ReceiptStrings.of(s.locale.languageCode).total
                              : s.total,
                          money(order.totals.payableMinor),
                          style: theme.textTheme.titleMedium,
                        ),
                        const SizedBox(height: WasselSpace.s1),
                        _PaymentLine(order: order),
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

/// The money was taken: by card before the store got the order, or in cash at the door.
bool _settled(OrderDto order) =>
    const {'CAPTURED', 'COLLECTED'}.contains(order.payment?.status);

/// How the order is paid; a card payment the provider has confirmed says so.
class _PaymentLine extends StatelessWidget {
  const _PaymentLine({required this.order});

  final OrderDto order;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final pay = PaymentStrings.of(context);
    final online = order.paymentMethod == OrderDtoPaymentMethod.online;
    final style = theme.textTheme.bodySmall?.copyWith(
      color: theme.colorScheme.onSurfaceVariant,
    );
    if (online && _settled(order)) {
      final color = toneColors(context, Tone.good).foreground;
      return Row(
        key: const Key('order-paid'),
        children: [
          Icon(Icons.check_circle_rounded, size: 18, color: color),
          const SizedBox(width: WasselSpace.s1),
          Expanded(
            child: Text(
              pay.paidByCard,
              style: style?.copyWith(color: color, fontWeight: FontWeight.w600),
            ),
          ),
        ],
      );
    }
    return Align(
      alignment: AlignmentDirectional.centerStart,
      child: Text(
        online ? pay.paidOnline : AppStrings.of(context).payCash,
        style: style,
      ),
    );
  }
}

/// Sent a moment ago, by the phone's clock.
bool _justSent(OrderDto order, DateTime now) {
  final sent = order.placedAt;
  if (order.customerStatus != 'WAITING_FOR_STORE' || sent == null) return false;
  return now.difference(sent).abs() < const Duration(seconds: 20);
}

/// The state of the order on its road. It celebrates an order that was just sent, and one that
/// arrives while the customer looks on; not one opened later from the list.
class _Journey extends StatefulWidget {
  const _Journey({super.key, required this.order});

  final OrderDto order;

  @override
  State<_Journey> createState() => _JourneyState();
}

class _JourneyState extends State<_Journey> {
  late final bool _sent = _justSent(widget.order, DateTime.now());
  bool _arrived = false;

  @override
  void didUpdateWidget(_Journey old) {
    super.didUpdateWidget(old);
    if (widget.order.customerStatus == 'DELIVERED' &&
        old.order.customerStatus != 'DELIVERED') {
      _arrived = true;
    }
  }

  @override
  Widget build(BuildContext context) {
    final order = widget.order;
    return OrderProgress(
      // The arrival is a celebration of its own.
      key: ValueKey(_arrived),
      customerStatus: order.customerStatus,
      label: orderStatusText(
        AppStrings.of(context),
        order.customerStatus,
        localDate: order.deliveryWindow?.localDate,
        localStart: order.deliveryWindow?.localStart,
        localEnd: order.deliveryWindow?.localEnd,
      ),
      arrival: arrivalText(
        context,
        fromMinutes: order.arrival?.fromMinutes,
        toMinutes: order.arrival?.toMinutes,
        earliest: order.arrival?.earliest,
        latest: order.arrival?.latest,
        late: order.arrival?.isLate,
      ),
      late: order.arrival?.isLate ?? false,
      note: readyAroundText(context, order.readyAround),
      celebrate: _arrived || _sent,
      onUpdates: () => showOrderUpdates(context, order.id),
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
        loading: const ListSkeleton(),
        onRetry: () => ref.invalidate(ordersProvider),
        data: (orders) => orders.isEmpty
            ? EmptyPanel(message: s.noOrders)
            : RefreshIndicator(
                onRefresh: () => ref.refresh(ordersProvider.future),
                child: OrderList(orders: orders),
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
