import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/providers.dart';
import '../../core/routing/gate.dart';
import '../../shared/widgets/async_view.dart';
import '../../shared/widgets/brand_logo.dart';
import '../addresses/cart_address_check.dart';
import '../favourites/favourite_strings.dart';
import '../nominations/nominations_entry.dart';
import '../notifications/notifications_screen.dart';
import '../search/search_screen.dart' show searchFocusProvider;
import '../shop_providers.dart';
import '../stores/store_feed_view.dart';
import '../stores/store_repository.dart';
import 'active_order_card.dart';
import 'home_banners.dart';
import 'kind_grid.dart';

export '../stores/store_card.dart' show OpenBadge, StoreCard;

/// Home: what can be ordered at the chosen address (T-MOBILE-010).
class HomeScreen extends ConsumerWidget {
  const HomeScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final address = ref.watch(deliveryAddressProvider);
    return Scaffold(
      bottomNavigationBar: const CartBar(),
      body: Column(
        children: [
          HeaderBand(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(16, 4, 16, 16),
              child: Column(
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: Align(
                          alignment: AlignmentDirectional.centerStart,
                          child: BrandLogo(height: 34),
                        ),
                      ),
                      IconButton(
                        key: const Key('open-favourites'),
                        tooltip: FavouriteStrings.of(context).title,
                        color: context.palette.onHeader,
                        icon: const Icon(Icons.favorite_border_rounded),
                        onPressed: () => context.push(Routes.favourites),
                      ),
                      NotificationsBell(color: context.palette.onHeader),
                    ],
                  ),
                  if (address.value case final AddressDto a) ...[
                    const SizedBox(height: WasselSpace.s2),
                    _DeliverTo(address: a),
                  ],
                ],
              ),
            ),
          ),
          Expanded(
            child: address is AsyncData && address.value != null
                ? const _Browse()
                : _BelowNotices(
                    child: AsyncView(
                      value: address,
                      onRetry: () => ref.invalidate(addressesProvider),
                      data: (_) => const NoAddressPanel(),
                    ),
                  ),
          ),
        ],
      ),
    );
  }
}

/// What needs the customer's attention first. It scrolls with the page: with large text on a small
/// phone it can fill the screen.
class _Notices extends ConsumerWidget {
  const _Notices();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final me = ref.watch(profileProvider).value;
    return Column(
      children: [
        if (me != null && !me.phoneVerified) const VerifyPhoneBanner(),
        const NominationsEntry(),
      ],
    );
  }
}

/// A message in the space the notices and [top] leave, or below them.
class _BelowNotices extends StatelessWidget {
  const _BelowNotices({this.top, required this.child});

  final Widget? top;
  final Widget child;

  @override
  Widget build(BuildContext context) => CustomScrollView(
    slivers: [
      const SliverToBoxAdapter(child: _Notices()),
      SliverToBoxAdapter(child: top),
      SliverFillRemaining(hasScrollBody: false, child: child),
    ],
  );
}

/// The delivery address on the header. On a surface of its own: small text on the header colour
/// would be hard to read.
class _DeliverTo extends StatelessWidget {
  const _DeliverTo({required this.address});

  final AddressDto address;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final theme = Theme.of(context);
    return Material(
      color: theme.colorScheme.surface,
      borderRadius: BorderRadius.circular(WasselRadius.card),
      clipBehavior: Clip.antiAlias,
      child: Padding(
        padding: const EdgeInsetsDirectional.fromSTEB(14, 8, 6, 8),
        child: Row(
          children: [
            Icon(Icons.place_rounded, color: theme.colorScheme.primary),
            const SizedBox(width: WasselSpace.s3),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    '${s.deliverTo}: ${address.label}',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: theme.textTheme.titleSmall,
                  ),
                  Text(
                    address.details,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: theme.colorScheme.onSurfaceVariant,
                    ),
                  ),
                ],
              ),
            ),
            TextButton(
              onPressed: () => context.push(Routes.addresses),
              child: Text(s.changeAddress),
            ),
          ],
        ),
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

  Future<void> _refresh(WidgetRef ref) async {
    ref
      ..invalidate(activeOrderProvider)
      ..invalidate(bannersProvider)
      ..invalidate(storeFeedProvider);
    // A failure shows on the screen itself.
    await ref.refresh(browseProvider.future).then((_) {}, onError: (_) {});
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context);
    Widget withOrder(Widget child) =>
        _BelowNotices(top: const ActiveOrderCard(), child: child);
    final browse = ref.watch(browseProvider);
    if (browse is! AsyncData) {
      return _BelowNotices(
        child: AsyncView(
          value: browse,
          onRetry: () => ref.invalidate(browseProvider),
          data: (_) => const SizedBox.shrink(),
        ),
      );
    }
    return AsyncView(
      value: browse,
      onRetry: () => ref.invalidate(browseProvider),
      data: (result) => switch (result) {
        null => const SizedBox.shrink(),
        NotCovered() => withOrder(EmptyPanel(message: s.notCovered)),
        ChooseMarket(:final markets) => ListView(
          padding: const EdgeInsets.only(bottom: 16),
          children: [
            const _Notices(),
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
              child: Text(
                s.chooseMarket,
                style: Theme.of(context).textTheme.titleLarge,
              ),
            ),
            for (final m in markets)
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16),
                child: Card(
                  child: ListTile(
                    title: Text(m.marketName),
                    trailing: const Icon(Icons.chevron_right),
                    onTap: () => _chooseMarket(context, ref, m.marketId),
                  ),
                ),
              ),
          ],
        ),
        KindsHere(:final kinds) when kinds.isEmpty => _BelowNotices(
          top: const Column(children: [ActiveOrderCard(), HomeBanners()]),
          child: EmptyPanel(message: s.noStores),
        ),
        // One kind: its stores, with the filters. Several: the kinds, then what is open.
        KindsHere(:final kinds) when kinds.length == 1 => StoreFeedView(
          onRefresh: () => _refresh(ref),
          header: const [
            SliverToBoxAdapter(child: _Notices()),
            SliverToBoxAdapter(child: ActiveOrderCard()),
            SliverToBoxAdapter(child: _SearchShortcut()),
            SliverToBoxAdapter(child: HomeBanners()),
          ],
        ),
        KindsHere(:final kinds) => StoreFeedView(
          onRefresh: () => _refresh(ref),
          openNowOnly: true,
          header: [
            const SliverToBoxAdapter(child: _Notices()),
            const SliverToBoxAdapter(child: ActiveOrderCard()),
            const SliverToBoxAdapter(child: _SearchShortcut()),
            const SliverToBoxAdapter(child: HomeBanners()),
            KindGrid(kinds: kinds),
            SliverToBoxAdapter(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(16, 24, 16, 4),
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

/// Looks like the search box and opens the search tab.
class _SearchShortcut extends ConsumerWidget {
  const _SearchShortcut();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    final muted = theme.colorScheme.onSurfaceVariant;
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
      child: Semantics(
        button: true,
        child: Material(
          color: theme.colorScheme.surface,
          shape: StadiumBorder(
            side: BorderSide(color: theme.colorScheme.outline),
          ),
          clipBehavior: Clip.antiAlias,
          child: InkWell(
            key: const Key('home-search'),
            onTap: () {
              ref.read(searchFocusProvider).requestFocus();
              context.go(Routes.search);
            },
            child: Padding(
              padding: const EdgeInsets.symmetric(
                horizontal: WasselSpace.s3,
                vertical: WasselSpace.s3,
              ),
              child: Row(
                children: [
                  Icon(Icons.search_rounded, color: muted),
                  const SizedBox(width: WasselSpace.s3),
                  Expanded(
                    child: Text(
                      AppStrings.of(context).searchHint,
                      style: theme.textTheme.bodyLarge?.copyWith(color: muted),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// Browsing and search need somewhere to deliver to.
class NoAddressPanel extends StatelessWidget {
  const NoAddressPanel({super.key});

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    return EmptyPanel(
      title: s.noAddressTitle,
      message: s.noAddressBody,
      action: FilledButton(
        onPressed: () => context.push(Routes.newAddress),
        child: Text(s.addAddress),
      ),
    );
  }
}

/// Opens the cart, across the bottom of the screen; nothing while the cart is empty.
class CartBar extends ConsumerWidget {
  const CartBar({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final count = ref.watch(cartCountProvider);
    if (count == 0) return const SizedBox.shrink();
    return SafeArea(
      top: false,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
        child: FilledButton.icon(
          key: const Key('open-cart'),
          style: FilledButton.styleFrom(
            minimumSize: const Size.fromHeight(WasselSize.controlLg),
          ),
          onPressed: () {
            // The "added to your cart" note would otherwise cover the checkout button.
            ScaffoldMessenger.of(context).hideCurrentSnackBar();
            context.push(Routes.cart);
          },
          icon: const Icon(Icons.shopping_bag_outlined),
          label: Text(AppStrings.of(context).viewCart(count)),
        ),
      ),
    );
  }
}

/// Reminds an unverified customer that ordering needs a confirmed phone (D-021).
class VerifyPhoneBanner extends StatelessWidget {
  const VerifyPhoneBanner({super.key});

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
      child: Notice(
        icon: Icons.phone_iphone_rounded,
        message: s.verifyBanner,
        action: TextButton(
          onPressed: () => context.go(Routes.verifyPhone),
          child: Text(s.verifyNow),
        ),
      ),
    );
  }
}
