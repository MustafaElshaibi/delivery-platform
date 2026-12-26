import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/formatting.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import 'later_strings.dart';

/// The order's window in words; null for an order for now, or one whose fields cannot be read.
String? orderWindowText(OrderDtoDeliveryWindow? window, String languageCode) =>
    window == null
    ? null
    : storeWindow(
        localDate: window.localDate,
        localStart: window.localStart,
        localEnd: window.localEnd,
        languageCode: languageCode,
      );

/// The order's status in words. A scheduled order says when.
String orderStatusText(
  AppStrings s,
  String customerStatus, {
  required String? localDate,
  required String? localStart,
  required String? localEnd,
}) {
  if (customerStatus != 'SCHEDULED' ||
      localDate == null ||
      localStart == null ||
      localEnd == null) {
    return s.orderStatus(customerStatus);
  }
  final t = LaterStrings.of(s.locale.languageCode);
  final window = storeWindow(
    localDate: localDate,
    localStart: localStart,
    localEnd: localEnd,
    languageCode: t.languageCode,
  );
  return window == null ? t.scheduled : t.scheduledFor(window);
}

/// What a later order says under its status: when it comes, until when the store may answer,
/// and until when the customer can cancel. Nothing for an order for now.
class OrderWindowCard extends StatelessWidget {
  const OrderWindowCard({super.key, required this.order});

  final OrderDto order;

  @override
  Widget build(BuildContext context) {
    final window = order.deliveryWindow;
    if (window == null) return const SizedBox.shrink();
    final s = AppStrings.of(context);
    final t = LaterStrings.of(s.locale.languageCode);
    final theme = Theme.of(context);
    final text = orderWindowText(window, t.languageCode);
    String? moment(DateTime? at) => at == null
        ? null
        : storeMoment(
            at,
            startsAt: window.startsAt,
            localDate: window.localDate,
            localStart: window.localStart,
            languageCode: t.languageCode,
          );
    final answer = moment(order.acceptanceDeadline);
    final until = moment(order.cancellationDeadline);
    final lines = [
      if (order.status == OrderDtoStatus.placed) ...[
        if (answer != null) t.answerBy(answer),
      ],
      // The server says whether the customer can still cancel; the app never judges the time.
      if (order.status == OrderDtoStatus.accepted && order.customerCanCancel)
        if (until != null) '${t.cancelUntil(until)} ${t.afterThat}',
      if ((order.status == OrderDtoStatus.accepted &&
              !order.customerCanCancel) ||
          order.status == OrderDtoStatus.preparing ||
          order.status == OrderDtoStatus.ready)
        t.cancelEnded,
    ];
    return Padding(
      padding: const EdgeInsets.only(top: WasselSpace.s3),
      child: Panel(
        key: const Key('order-window'),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (text != null)
              MergeSemantics(
                child: Row(
                  children: [
                    Icon(Icons.event_rounded, color: theme.colorScheme.primary),
                    const SizedBox(width: WasselSpace.s3),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            t.deliveryTime,
                            style: theme.textTheme.bodySmall,
                          ),
                          Text(text, style: theme.textTheme.titleMedium),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            for (final line in lines) ...[
              const SizedBox(height: WasselSpace.s2),
              Text(line),
            ],
          ],
        ),
      ),
    );
  }
}
