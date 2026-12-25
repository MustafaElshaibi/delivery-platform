import 'package:dp_api_client/dp_api_client.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/routing/gate.dart';
import 'receipt_strings.dart';

/// Who sells and who delivers, as the server says (T-ORDER-014).
class SellerLine extends StatelessWidget {
  const SellerLine({
    super.key,
    required this.storeName,
    required this.storeNameAr,
    required this.provider,
  });

  final String storeName;
  final String? storeNameAr;

  /// `WASSEL`, `STORE` or `STORE_OR_WASSEL`; anything newer says nothing about delivery.
  final String provider;

  @override
  Widget build(BuildContext context) {
    final t = ReceiptStrings.of(AppStrings.of(context).locale.languageCode);
    final theme = Theme.of(context);
    final style = theme.textTheme.bodySmall?.copyWith(
      color: theme.colorScheme.onSurfaceVariant,
    );
    final delivery = switch (provider) {
      'WASSEL' => t.byWassel,
      'STORE' => t.byStore,
      'STORE_OR_WASSEL' => t.byStoreOrWassel,
      _ => null,
    };
    final name = t.languageCode == 'ar'
        ? (storeNameAr ?? storeName)
        : storeName;
    return Column(
      key: const Key('seller-line'),
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(t.soldByNamed(name), style: style),
        if (delivery != null) Text(delivery, style: style),
      ],
    );
  }
}

/// The order screen's seller lines, and the way to the receipt once the order is delivered.
class OrderSellerAndReceipt extends StatelessWidget {
  const OrderSellerAndReceipt({super.key, required this.order});

  final OrderDto order;

  @override
  Widget build(BuildContext context) {
    final t = ReceiptStrings.of(AppStrings.of(context).locale.languageCode);
    return Padding(
      padding: const EdgeInsets.only(top: 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          SellerLine(
            storeName: order.seller.storeName,
            storeNameAr: order.seller.storeNameAr,
            provider: order.deliveryProvider.toJson(),
          ),
          if (order.status == OrderDtoStatus.completed)
            OutlinedButton.icon(
              key: const Key('open-receipt'),
              icon: const Icon(Icons.receipt_long_rounded),
              label: Text(t.open),
              onPressed: () => context.push(Routes.receipt(order.id)),
            ),
        ],
      ),
    );
  }
}
