import 'package:dp_api_client/dp_api_client.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:dp_mobile_core/formatting.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/l10n/localized.dart';
import '../../core/providers.dart';
import '../../core/routing/gate.dart';
import '../../shared/widgets/async_view.dart';
import '../addresses/cart_address_check.dart';
import '../courier_application/courier_application_strings.dart';
import '../nominations/nominations_entry.dart';
import '../notifications/notifications_screen.dart';
import '../reviews/rating_label.dart';
import '../shop_providers.dart';
import '../stores/store_repository.dart';

/// Home: the stores that deliver to the chosen address.
class HomeScreen extends ConsumerWidget {
  const HomeScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context);
    final me = ref.watch(profileProvider).value;
    final address = ref.watch(deliveryAddressProvider);
    return Scaffold(
      appBar: AppBar(
        title: Text(
          appNameOf(
            ref.watch(brandingProvider),
            Localizations.localeOf(context),
          ),
        ),
        actions: [
          const NotificationsBell(),
          IconButton(
            tooltip: s.myOrders,
            icon: const Icon(Icons.receipt_long),
            onPressed: () => context.push(Routes.orders),
          ),
          IconButton(
            key: const Key('open-account'),
            tooltip: CourierApplicationStrings.of(context).account,
            icon: const Icon(Icons.account_circle_outlined),
            onPressed: () => context.push(Routes.account),
          ),
          TextButton(
            onPressed: () => ref.read(authRepositoryProvider).signOut(),
            child: Text(s.signOut),
          ),
        ],
      ),
      floatingActionButton: const CartButton(),
      body: Column(
        children: [
          if (me != null && !me.phoneVerified) const VerifyPhoneBanner(),
          const NominationsEntry(),
          if (address.value case final AddressDto a) _DeliverTo(address: a),
          Expanded(
            child: AsyncView(
              value: address,
              onRetry: () => ref.invalidate(addressesProvider),
              data: (a) => a == null
                  ? EmptyPanel(
                      title: s.noAddressTitle,
                      message: s.noAddressBody,
                      action: FilledButton(
                        onPressed: () => context.push(Routes.newAddress),
                        child: Text(s.addAddress),
                      ),
                    )
                  : const _StoreList(),
            ),
          ),
        ],
      ),
    );
  }
}

class _DeliverTo extends StatelessWidget {
  const _DeliverTo({required this.address});

  final AddressDto address;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    return ListTile(
      leading: const Icon(Icons.place_outlined),
      title: Text('${s.deliverTo}: ${address.label}'),
      subtitle: Text(
        address.details,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
      ),
      trailing: TextButton(
        onPressed: () => context.push(Routes.addresses),
        child: Text(s.changeAddress),
      ),
    );
  }
}

class _StoreList extends ConsumerWidget {
  const _StoreList();

  /// Saves the choice on the address, so browsing, quote and order use the same market.
  Future<void> _chooseMarket(
    BuildContext context,
    WidgetRef ref,
    String marketId,
  ) async {
    final s = AppStrings.of(context);
    final messenger = ScaffoldMessenger.of(context);
    // This list can be replaced while the choice is being saved.
    final providers = ProviderScope.containerOf(context, listen: false);
    final repository = ref.read(addressRepositoryProvider);
    try {
      final address = await ref.read(deliveryAddressProvider.future);
      if (address == null) return;
      await repository.setMarket(address.id, marketId);
      providers.invalidate(addressesProvider);
      if (context.mounted) {
        await confirmCartFits(context, ref, address.id, canKeep: false);
      }
    } catch (error) {
      messenger.showSnackBar(SnackBar(content: Text(failureMessage(error, s))));
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context);
    return AsyncView(
      value: ref.watch(browseProvider),
      onRetry: () => ref.invalidate(browseProvider),
      data: (result) => switch (result) {
        null => const SizedBox.shrink(),
        NotCovered() => EmptyPanel(message: s.notCovered),
        ChooseMarket(:final markets) => ListView(
          padding: const EdgeInsets.all(16),
          children: [
            Text(s.chooseMarket),
            const SizedBox(height: 8),
            for (final m in markets)
              Card(
                child: ListTile(
                  title: Text(m.marketName),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () => _chooseMarket(context, ref, m.marketId),
                ),
              ),
          ],
        ),
        StoresHere(:final stores) when stores.isEmpty => EmptyPanel(
          message: s.noStores,
        ),
        StoresHere(:final stores) => RefreshIndicator(
          onRefresh: () => ref.refresh(browseProvider.future),
          child: ListView.builder(
            padding: const EdgeInsets.fromLTRB(12, 4, 12, 88),
            itemCount: stores.length,
            itemBuilder: (_, i) => StoreCard(store: stores[i]),
          ),
        ),
      },
    );
  }
}

class StoreCard extends StatelessWidget {
  const StoreCard({super.key, required this.store});

  final PublicStoreDto store;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final minimum = store.minimumOrderMinor;
    final details = [
      localizedName(s, store.type.name, store.type.nameAr),
      s.prepTime(store.prepTimeMinutes.toInt()),
      if (minimum != null && !isZeroMinor(minimum))
        s.minimumOrder(
          formatMoney(
            minimum,
            exponent: store.currency.exponent.toInt(),
            currency: store.currency.code,
          ),
        ),
    ];
    return Card(
      child: ListTile(
        title: Text(localizedName(s, store.name, store.nameAr)),
        subtitle: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            if (store.rating case final rating?) RatingLabel(rating: rating),
            Text(details.join(' · ')),
          ],
        ),
        trailing: OpenBadge(openNow: store.openNow),
        onTap: () => context.push(Routes.store(store.id)),
      ),
    );
  }
}

/// Whether a store takes orders now, as the server computed it (hours in the store's zone).
class OpenBadge extends StatelessWidget {
  const OpenBadge({super.key, required this.openNow});

  final OpenNowDto openNow;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final scheme = Theme.of(context).colorScheme;
    final label = switch (openNow.reason) {
      _ when openNow.open => s.storeOpen,
      OpenNowDtoReason.busy => s.storeBusy,
      OpenNowDtoReason.outsideHours => s.storeClosedNow,
      OpenNowDtoReason.temporarilyClosed => s.storeTemporarilyClosed,
      _ => s.storeUnavailableShort,
    };
    return Chip(
      label: Text(label),
      backgroundColor: openNow.open
          ? scheme.primaryContainer
          : scheme.surfaceContainerHighest,
    );
  }
}

/// Opens the cart; hidden while the cart is empty.
class CartButton extends ConsumerWidget {
  const CartButton({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final count = ref.watch(cartCountProvider);
    if (count == 0) return const SizedBox.shrink();
    return FloatingActionButton.extended(
      heroTag: 'cart',
      onPressed: () {
        // The "added to your cart" note would otherwise cover the checkout button.
        ScaffoldMessenger.of(context).hideCurrentSnackBar();
        context.push(Routes.cart);
      },
      icon: const Icon(Icons.shopping_cart_outlined),
      label: Text(AppStrings.of(context).viewCart(count)),
    );
  }
}

/// Reminds an unverified customer that ordering needs a confirmed phone (D-021).
class VerifyPhoneBanner extends StatelessWidget {
  const VerifyPhoneBanner({super.key});

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    return MaterialBanner(
      content: Text(s.verifyBanner),
      actions: [
        TextButton(
          onPressed: () => context.go(Routes.verifyPhone),
          child: Text(s.verifyNow),
        ),
      ],
    );
  }
}
