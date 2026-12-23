import 'package:dp_api_client/dp_api_client.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/providers.dart';
import '../../core/routing/gate.dart';
import '../../shared/widgets/async_view.dart';
import '../addresses/cart_address_check.dart';
import '../courier_application/courier_application_strings.dart';
import '../nominations/nominations_entry.dart';
import '../notifications/notifications_screen.dart';
import '../shop_providers.dart';
import '../stores/store_feed_view.dart';
import '../stores/store_repository.dart';
import 'active_order_card.dart';
import 'kind_grid.dart';

export '../stores/store_card.dart' show OpenBadge, StoreCard;

/// Home: what can be ordered at the chosen address (T-MOBILE-010).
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
          // With large text on a narrow phone the words would push the icons off the bar.
          if (MediaQuery.sizeOf(context).width <
              MediaQuery.textScalerOf(context).scale(300))
            IconButton(
              tooltip: s.signOut,
              icon: const Icon(Icons.logout),
              onPressed: () => ref.read(authRepositoryProvider).signOut(),
            )
          else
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
                  : const _Browse(),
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

class _Browse extends ConsumerWidget {
  const _Browse();

  /// Saves the choice on the address, so browsing, quote and order use the same market.
  Future<void> _chooseMarket(
    BuildContext context,
    WidgetRef ref,
    String marketId,
  ) async {
    final s = AppStrings.of(context);
    final messenger = ScaffoldMessenger.of(context);
    try {
      final address = await ref.read(deliveryAddressProvider.future);
      if (address == null) return;
      await ref.read(addressRepositoryProvider).setMarket(address.id, marketId);
      ref.invalidate(addressesProvider);
      if (context.mounted) {
        await confirmCartFits(context, ref, address.id, canKeep: false);
      }
    } catch (error) {
      messenger.showSnackBar(SnackBar(content: Text(failureMessage(error, s))));
    }
  }

  Future<void> _refresh(WidgetRef ref) async {
    ref
      ..invalidate(activeOrderProvider)
      ..invalidate(storeFeedProvider);
    // A failure shows on the screen itself.
    await ref.refresh(browseProvider.future).then((_) {}, onError: (_) {});
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context);
    Widget withOrder(Widget child) => Column(
      children: [
        const ActiveOrderCard(),
        Expanded(child: child),
      ],
    );
    return AsyncView(
      value: ref.watch(browseProvider),
      onRetry: () => ref.invalidate(browseProvider),
      data: (result) => switch (result) {
        null => const SizedBox.shrink(),
        NotCovered() => withOrder(EmptyPanel(message: s.notCovered)),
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
        KindsHere(:final kinds) when kinds.isEmpty => withOrder(
          EmptyPanel(message: s.noStores),
        ),
        // One kind: its stores, with the filters. Several: the kinds, then what is open.
        KindsHere(:final kinds) when kinds.length == 1 => StoreFeedView(
          onRefresh: () => _refresh(ref),
          header: const [SliverToBoxAdapter(child: ActiveOrderCard())],
        ),
        KindsHere(:final kinds) => StoreFeedView(
          onRefresh: () => _refresh(ref),
          openNowOnly: true,
          header: [
            const SliverToBoxAdapter(child: ActiveOrderCard()),
            KindGrid(kinds: kinds),
            SliverToBoxAdapter(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(16, 16, 16, 4),
                child: Semantics(
                  header: true,
                  child: Text(
                    s.openNowTitle,
                    style: Theme.of(context).textTheme.titleLarge,
                  ),
                ),
              ),
            ),
          ],
        ),
      },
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
