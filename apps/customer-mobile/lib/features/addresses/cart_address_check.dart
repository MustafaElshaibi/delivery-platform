import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../shop_providers.dart';

/// Refusals that mean the cart's store cannot serve the address (not that it is closed or busy).
const _cannotDeliver = {
  'ADDRESS_MARKET_MISMATCH',
  'ADDRESS_MARKET_UNAVAILABLE',
  'OUTSIDE_SERVICE_AREA',
};

/// After an address or market change, asks the server whether the cart still fits (DC-003) and,
/// when it does not, asks the customer what to do. Returns false when they want the previous
/// address back. Any other outcome is left to checkout, which re-validates everything.
Future<bool> confirmCartFits(
  BuildContext context,
  WidgetRef ref,
  String addressId, {
  bool canKeep = true,
}) async {
  try {
    final orders = ref.read(orderRepositoryProvider);
    final cart = await ref.read(cartProvider.future);
    if (cart.items.isEmpty) return true;
    await orders.quote(addressId);
    return true;
  } on ServerRejection catch (e) {
    if (!_cannotDeliver.contains(e.code)) return true;
  } catch (_) {
    return true;
  }
  if (!context.mounted) return true;
  final s = AppStrings.of(context);
  final empty = await showDialog<bool>(
    context: context,
    barrierDismissible: false,
    builder: (context) => AlertDialog(
      title: Text(s.cartAddressTitle),
      content: Text(s.cartAddressBody),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(false),
          // A market choice is already saved: there is no previous address to return to.
          child: Text(canKeep ? s.keepAddress : s.cancel),
        ),
        FilledButton(
          onPressed: () => Navigator.of(context).pop(true),
          child: Text(s.emptyCart),
        ),
      ],
    ),
  );
  if (empty != true) return false;
  if (!context.mounted) return false;
  try {
    await ref.read(cartProvider.notifier).clear();
  } catch (_) {
    return false;
  }
  return true;
}
