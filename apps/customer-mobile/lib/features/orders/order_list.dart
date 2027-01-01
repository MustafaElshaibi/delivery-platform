import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/formatting.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/l10n/localized.dart';
import '../../core/routing/gate.dart';
import '../home/home_strings.dart';
import '../later/later_strings.dart';
import '../later/order_window_card.dart';
import '../shop_providers.dart';
import '../stores/store_pictures.dart';
import 'arrival_time.dart';
import 'order_progress.dart';
import 'reorder_button.dart';

/// The icon keys of stores that sell cooked food; the others are shops.
const _food = {'restaurant', 'home_kitchen', 'bakery'};

/// The statuses of an order that has ended, which can be ordered again (T-MOBILE-011).
final _ended = <OrderSummaryDtoStatus>{
  OrderSummaryDtoStatus.completed,
  OrderSummaryDtoStatus.cancelled,
  OrderSummaryDtoStatus.rejected,
  OrderSummaryDtoStatus.expired,
  OrderSummaryDtoStatus.fulfillmentFailed,
};

/// How many orders the server sends at most.
const _mostOrders = 50;

/// The customer's orders, newest first, all or by kind of store. The choice shows only when
/// there is something to choose between.
class OrderList extends StatefulWidget {
  const OrderList({super.key, required this.orders});

  final List<OrderSummaryDto> orders;

  @override
  State<OrderList> createState() => _OrderListState();
}

class _OrderListState extends State<OrderList> {
  /// Null: all of them.
  bool? _onlyFood;

  @override
  Widget build(BuildContext context) {
    final h = HomeStrings.of(context);
    final food = widget.orders.where((o) => _food.contains(o.storeIcon));
    final mixed = food.isNotEmpty && food.length < widget.orders.length;
    final onlyFood = mixed ? _onlyFood : null;
    final shown = [
      for (final o in widget.orders)
        if (onlyFood == null || _food.contains(o.storeIcon) == onlyFood) o,
    ];
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
      children: [
        if (mixed)
          Padding(
            padding: const EdgeInsets.only(bottom: WasselSpace.s3),
            child: Wrap(
              spacing: 8,
              runSpacing: 4,
              children: [
                for (final (key, label, value) in [
                  ('all', h.all, null as bool?),
                  ('food', h.food, true),
                  ('shops', h.shops, false),
                ])
                  ChoiceChip(
                    key: Key('orders-$key'),
                    label: Text(label),
                    selected: onlyFood == value,
                    onSelected: (_) => setState(() => _onlyFood = value),
                  ),
              ],
            ),
          ),
        for (final (i, o) in shown.indexed)
          Padding(
            key: ValueKey('order-${o.id}'),
            padding: const EdgeInsets.only(bottom: WasselSpace.s3),
            child: Appear(
              index: i,
              child: _OrderCard(order: o),
            ),
          ),
        if (widget.orders.length >= _mostOrders)
          Padding(
            padding: const EdgeInsets.all(WasselSpace.s4),
            child: Text(
              h.thatIsAll,
              textAlign: TextAlign.center,
              style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                color: Theme.of(context).colorScheme.onSurfaceVariant,
              ),
            ),
          ),
      ],
    );
  }
}

class _OrderCard extends StatefulWidget {
  const _OrderCard({required this.order});

  final OrderSummaryDto order;

  @override
  State<_OrderCard> createState() => _OrderCardState();
}

class _OrderCardState extends State<_OrderCard> {
  bool _open = false;

  @override
  Widget build(BuildContext context) {
    final order = widget.order;
    final s = AppStrings.of(context);
    final h = HomeStrings.of(context);
    final theme = Theme.of(context);
    final muted = theme.colorScheme.onSurfaceVariant;
    final loc = MaterialLocalizations.of(context);
    final at = order.createdAt.toLocal();
    final waits = order.customerStatus == actionRequired;
    final window = order.deliveryWindow;
    final count = order.items.fold(0, (n, i) => n + i.quantity.toInt());
    // A scheduled order's status already says when.
    final forTime = window == null || order.customerStatus == 'SCHEDULED'
        ? null
        : storeWindow(
            localDate: window.localDate,
            localStart: window.localStart,
            localEnd: window.localEnd,
            languageCode: s.locale.languageCode,
          );
    return Card(
      margin: EdgeInsets.zero,
      clipBehavior: Clip.antiAlias,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          InkWell(
            key: Key('order-row-${order.id}'),
            onTap: () => context.push(Routes.order(order.id)),
            child: Padding(
              padding: const EdgeInsets.all(WasselSpace.s4),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Wrap(
                    alignment: WrapAlignment.spaceBetween,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    spacing: WasselSpace.s2,
                    runSpacing: WasselSpace.s1,
                    children: [
                      Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          if (waits) ...[
                            Icon(
                              Icons.error_rounded,
                              key: const Key('order-action-required'),
                              color: toneColors(
                                context,
                                Tone.waiting,
                              ).foreground,
                            ),
                            const SizedBox(width: WasselSpace.s2),
                          ],
                          Flexible(
                            child: StatusPill(
                              label: orderStatusText(
                                s,
                                order.customerStatus,
                                localDate: window?.localDate,
                                localStart: window?.localStart,
                                localEnd: window?.localEnd,
                              ),
                              tone: orderTone(order.customerStatus),
                            ),
                          ),
                        ],
                      ),
                      Text(
                        // The same digits as the time, the number and the amount.
                        '${toAsciiDigits(loc.formatMediumDate(at))} · ${loc.formatTimeOfDay(TimeOfDay.fromDateTime(at))}',
                        style: theme.textTheme.bodySmall?.copyWith(
                          color: muted,
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: WasselSpace.s3),
                  Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      StoreLogo(
                        url: order.storeLogoUrl,
                        iconKey: order.storeIcon,
                        size: 56,
                      ),
                      const SizedBox(width: WasselSpace.s3),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              localizedName(
                                s,
                                order.storeName,
                                order.storeNameAr,
                              ),
                              style: theme.textTheme.titleMedium,
                            ),
                            Text(
                              s.orderNumber(orderRef(order.orderNumber)),
                              style: theme.textTheme.bodySmall?.copyWith(
                                color: muted,
                              ),
                            ),
                            Text(
                              formatMoney(
                                order.payableMinor,
                                exponent: order.currencyExponent.toInt(),
                                currency: order.currency,
                              ),
                              style: theme.textTheme.titleSmall,
                            ),
                            if (orderStep(order.customerStatus) != null)
                              if (arrivalText(
                                        context,
                                        fromMinutes: order.arrival?.fromMinutes,
                                        toMinutes: order.arrival?.toMinutes,
                                        earliest: order.arrival?.earliest,
                                        latest: order.arrival?.latest,
                                        late: order.arrival?.isLate,
                                      ) ??
                                      readyAroundText(
                                        context,
                                        order.readyAround,
                                      )
                                  case final text?)
                                Text(
                                  text,
                                  key: Key('order-time-${order.id}'),
                                  style: theme.textTheme.bodySmall,
                                ),
                            if (forTime != null)
                              Text(
                                LaterStrings.of(s.locale.languageCode)
                                    .forTime(forTime),
                                style: theme.textTheme.bodySmall,
                              ),
                          ],
                        ),
                      ),
                      const Icon(Icons.chevron_right),
                    ],
                  ),
                ],
              ),
            ),
          ),
          if (count > 0) ...[
            const Divider(height: 1),
            Semantics(
              expanded: _open,
              child: InkWell(
                key: Key('order-items-${order.id}'),
                onTap: () => setState(() => _open = !_open),
                child: Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: WasselSpace.s4,
                    vertical: WasselSpace.s3,
                  ),
                  child: Row(
                    children: [
                      Expanded(child: Text(h.items(count))),
                      AnimatedRotation(
                        turns: _open ? 0.5 : 0,
                        duration: motionAllowed(context)
                            ? WasselMotion.base
                            : Duration.zero,
                        child: const Icon(Icons.expand_more_rounded),
                      ),
                    ],
                  ),
                ),
              ),
            ),
            AnimatedSize(
              duration: motionAllowed(context)
                  ? WasselMotion.base
                  : Duration.zero,
              curve: Curves.easeOutCubic,
              alignment: Alignment.topCenter,
              child: !_open
                  ? const SizedBox(width: double.infinity)
                  : Padding(
                      padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          for (final item in order.items)
                            Padding(
                              padding: const EdgeInsets.symmetric(vertical: 2),
                              child: Text(
                                '${item.quantity} × ${localizedName(s, item.name, item.nameAr)}',
                                style: theme.textTheme.bodyMedium?.copyWith(
                                  color: muted,
                                ),
                              ),
                            ),
                        ],
                      ),
                    ),
            ),
          ],
          if (_ended.contains(order.status))
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
              child: ReorderButton(orderId: order.id),
            ),
        ],
      ),
    );
  }
}
