import 'package:dp_api_client/dp_api_client.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/formatting.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/l10n/localized.dart';
import '../../core/providers.dart';
import '../../core/routing/gate.dart';
import '../../shared/widgets/async_view.dart';
import '../../shared/widgets/brand_logo.dart';
import '../addresses/cart_address_check.dart';
import '../nominations/nominations_entry.dart';
import '../notifications/notifications_screen.dart';
import '../reviews/rating_label.dart';
import '../search/search_screen.dart';
import '../shop_providers.dart';
import '../stores/store_repository.dart';

/// Home: the stores that deliver to the chosen address.
class HomeScreen extends ConsumerWidget {
  const HomeScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final me = ref.watch(profileProvider).value;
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
          if (me != null && !me.phoneVerified) const VerifyPhoneBanner(),
          const NominationsEntry(),
          Expanded(
            child: BrowseView(stores: (stores) => _StoreList(stores: stores)),
          ),
        ],
      ),
    );
  }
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

/// What browsing at the delivery address found: [stores] draws them when there are any, and every
/// other answer (no address, not covered, several markets, none) looks the same on each screen.
class BrowseView extends ConsumerWidget {
  const BrowseView({super.key, required this.stores});

  final Widget Function(List<PublicStoreDto> stores) stores;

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

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context);
    return AsyncView(
      value: ref.watch(deliveryAddressProvider),
      onRetry: () => ref.invalidate(addressesProvider),
      data: (address) => address == null
          ? EmptyPanel(
              title: s.noAddressTitle,
              message: s.noAddressBody,
              action: FilledButton(
                onPressed: () => context.push(Routes.newAddress),
                child: Text(s.addAddress),
              ),
            )
          : AsyncView(
              value: ref.watch(browseProvider),
              onRetry: () => ref.invalidate(browseProvider),
              data: (result) => switch (result) {
                null => const SizedBox.shrink(),
                NotCovered() => EmptyPanel(message: s.notCovered),
                ChooseMarket(:final markets) => ListView(
                  padding: const EdgeInsets.all(16),
                  children: [
                    Text(
                      s.chooseMarket,
                      style: Theme.of(context).textTheme.titleLarge,
                    ),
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
                StoresHere(stores: final found) when found.isEmpty =>
                  EmptyPanel(message: s.noStores),
                StoresHere(stores: final found) => stores(found),
              },
            ),
    );
  }
}

class _StoreList extends ConsumerStatefulWidget {
  const _StoreList({required this.stores});

  final List<PublicStoreDto> stores;

  @override
  ConsumerState<_StoreList> createState() => _StoreListState();
}

class _StoreListState extends ConsumerState<_StoreList> {
  /// Show only stores of this type (its code); null shows all.
  String? _type;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final stores = widget.stores;
    final types = {for (final x in stores) x.type.code: x.type}.values.toList();
    // Nothing to choose with one type; a chosen type may be gone after a refresh.
    final choice = types.length > 1;
    final shown = choice && types.any((x) => x.code == _type)
        ? stores.where((x) => x.type.code == _type).toList()
        : stores;
    return RefreshIndicator(
      onRefresh: () => ref.refresh(browseProvider.future),
      child: ListView(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 24),
        children: [
          _SearchShortcut(
            onTap: () {
              ref.read(searchFocusProvider).requestFocus();
              context.go(Routes.search);
            },
          ),
          const SizedBox(height: WasselSpace.s4),
          if (choice) ...[
            _TypeChoice(types: types, selected: _type, onPick: _pick),
            const SizedBox(height: WasselSpace.s6),
          ],
          Semantics(
            header: true,
            child: Text(
              s.storesHere,
              style: Theme.of(context).textTheme.titleLarge,
            ),
          ),
          const SizedBox(height: WasselSpace.s3),
          for (final store in shown)
            Padding(
              padding: const EdgeInsets.only(bottom: WasselSpace.s3),
              child: StoreCard(store: store),
            ),
        ],
      ),
    );
  }

  void _pick(String code) =>
      setState(() => _type = _type == code ? null : code);
}

/// The picture and tile colour of a store type, from the icon it picked in the console (D-068).
(IconData, Color) _look(
  BuildContext context,
  PublicStoreBranchTypeDtoIcon icon,
) {
  final p = context.palette;
  return switch (icon) {
    PublicStoreBranchTypeDtoIcon.restaurant => (
      Icons.restaurant_rounded,
      p.tilePeach,
    ),
    PublicStoreBranchTypeDtoIcon.homeKitchen => (
      Icons.soup_kitchen_rounded,
      p.tilePeach,
    ),
    PublicStoreBranchTypeDtoIcon.bakery => (
      Icons.bakery_dining_rounded,
      p.tileButter,
    ),
    PublicStoreBranchTypeDtoIcon.grocery => (
      Icons.shopping_basket_rounded,
      p.tileMint,
    ),
    PublicStoreBranchTypeDtoIcon.supermarket => (
      Icons.shopping_cart_rounded,
      p.tileMint,
    ),
    PublicStoreBranchTypeDtoIcon.pharmacy => (
      Icons.local_pharmacy_rounded,
      p.tileMint,
    ),
    PublicStoreBranchTypeDtoIcon.flowers => (
      Icons.local_florist_rounded,
      p.tilePeach,
    ),
    PublicStoreBranchTypeDtoIcon.electronics => (
      Icons.devices_rounded,
      p.tileButter,
    ),
    _ => (Icons.storefront_rounded, p.tileButter),
  };
}

/// One tile per store type found here: two share the width, more scroll sideways.
class _TypeChoice extends StatelessWidget {
  const _TypeChoice({
    required this.types,
    required this.selected,
    required this.onPick,
  });

  final List<PublicStoreBranchTypeDto> types;
  final String? selected;
  final ValueChanged<String> onPick;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    Widget tile(PublicStoreBranchTypeDto type) {
      final (icon, color) = _look(context, type.icon);
      return _KindTile(
        key: Key('store-type-${type.code}'),
        label: localizedName(s, type.name, type.nameAr),
        icon: icon,
        color: color,
        selected: selected == type.code,
        onTap: () => onPick(type.code),
      );
    }

    if (types.length == 2) {
      return Row(
        children: [
          Expanded(child: tile(types.first)),
          const SizedBox(width: WasselSpace.s3),
          Expanded(child: tile(types.last)),
        ],
      );
    }
    return SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      child: Row(
        children: [
          for (final (i, type) in types.indexed) ...[
            if (i > 0) const SizedBox(width: WasselSpace.s3),
            SizedBox(width: 132, child: tile(type)),
          ],
        ],
      ),
    );
  }
}

/// Looks like the search box and opens the search tab.
class _SearchShortcut extends StatelessWidget {
  const _SearchShortcut({required this.onTap});

  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final muted = theme.colorScheme.onSurfaceVariant;
    return Semantics(
      button: true,
      child: Material(
        color: theme.colorScheme.surface,
        shape: StadiumBorder(
          side: BorderSide(color: theme.colorScheme.outline),
        ),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          key: const Key('home-search'),
          onTap: onTap,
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
                    AppStrings.of(context).searchStores,
                    style: theme.textTheme.bodyLarge?.copyWith(color: muted),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// One store type; tapping it again shows every store.
class _KindTile extends StatelessWidget {
  const _KindTile({
    super.key,
    required this.label,
    required this.icon,
    required this.color,
    required this.selected,
    required this.onTap,
  });

  final String label;
  final IconData icon;
  final Color color;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Semantics(
      button: true,
      selected: selected,
      child: Material(
        color: selected ? palette.deep : color,
        borderRadius: BorderRadius.circular(WasselRadius.card),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.all(WasselSpace.s4),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Icon(
                  icon,
                  size: 36,
                  color: selected ? palette.onDeep : palette.onTile,
                ),
                const SizedBox(height: WasselSpace.s4),
                Text(
                  label,
                  style: Theme.of(context).textTheme.titleMedium?.copyWith(
                    color: selected ? palette.onDeep : palette.onTile,
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// The icon and tile of a store's type, where the store has no picture of its own.
class StoreTile extends StatelessWidget {
  const StoreTile({super.key, required this.icon, required this.size});

  /// The type's icon key.
  final PublicStoreBranchTypeDtoIcon icon;
  final double size;

  @override
  Widget build(BuildContext context) {
    final (picture, color) = _look(context, icon);
    return IconTile(icon: picture, color: color, size: size);
  }
}

/// The store's logo, or its type's icon while there is none or it cannot be loaded.
class StoreLogo extends StatelessWidget {
  const StoreLogo({super.key, required this.store, required this.size});

  final PublicStoreDto store;
  final double size;

  @override
  Widget build(BuildContext context) {
    final fallback = StoreTile(icon: store.type.icon, size: size);
    final url = store.logoUrl;
    if (url == null) return fallback;
    return ClipRRect(
      borderRadius: BorderRadius.circular(WasselRadius.control),
      // A logo can be transparent, and dark on nothing cannot be read in the dark theme.
      child: ColoredBox(
        color: Colors.white,
        child: Image.network(
          url,
          width: size,
          height: size,
          fit: BoxFit.cover,
          cacheWidth: (size * MediaQuery.devicePixelRatioOf(context)).round(),
          loadingBuilder: (_, child, progress) =>
              progress == null ? child : fallback,
          errorBuilder: (_, _, _) => fallback,
          excludeFromSemantics: true, // the name is beside it
        ),
      ),
    );
  }
}

/// The store's cover photo, as wide as its parent; its type's colour while it loads or if it
/// cannot be loaded.
class StoreCover extends StatelessWidget {
  const StoreCover({super.key, required this.store, required this.url});

  final PublicStoreDto store;
  final String url;

  @override
  Widget build(BuildContext context) {
    final empty = ColoredBox(
      color: _look(context, store.type.icon).$2,
      child: const SizedBox.expand(),
    );
    return Image.network(
      url,
      width: double.infinity,
      height: double.infinity,
      fit: BoxFit.cover,
      cacheWidth:
          (MediaQuery.sizeOf(context).width *
                  MediaQuery.devicePixelRatioOf(context))
              .round(),
      loadingBuilder: (_, child, progress) => progress == null ? child : empty,
      errorBuilder: (_, _, _) => empty,
      excludeFromSemantics: true,
    );
  }
}

/// A store in a list: its cover photo above the facts when it has one, or a row with its logo.
class StoreCard extends StatelessWidget {
  const StoreCard({super.key, required this.store});

  final PublicStoreDto store;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final theme = Theme.of(context);
    final cover = store.coverUrl;
    final facts = Padding(
      padding: const EdgeInsets.all(WasselSpace.s3),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (cover == null || store.logoUrl != null) ...[
            StoreLogo(store: store, size: cover == null ? 84 : 56),
            SizedBox(width: cover == null ? WasselSpace.s4 : WasselSpace.s3),
          ],
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  localizedName(s, store.name, store.nameAr),
                  style: theme.textTheme.titleMedium,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                ),
                const SizedBox(height: 2),
                StoreFacts(store: store),
                const SizedBox(height: WasselSpace.s2),
                OpenBadge(openNow: store.openNow),
              ],
            ),
          ),
        ],
      ),
    );
    return Card(
      margin: EdgeInsets.zero,
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: () => context.push(Routes.store(store.id)),
        child: cover == null
            ? facts
            : Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  AspectRatio(
                    aspectRatio: 2,
                    child: StoreCover(store: store, url: cover),
                  ),
                  facts,
                ],
              ),
      ),
    );
  }
}

/// Kind, rating, preparation time and minimum order of a store, on as many lines as they need.
class StoreFacts extends StatelessWidget {
  const StoreFacts({super.key, required this.store});

  final PublicStoreDto store;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final theme = Theme.of(context);
    final minimum = store.minimumOrderMinor;
    return DefaultTextStyle.merge(
      style: theme.textTheme.bodySmall?.copyWith(
        color: theme.colorScheme.onSurfaceVariant,
      ),
      child: Wrap(
        spacing: WasselSpace.s3,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          if (store.rating case final rating?) RatingLabel(rating: rating),
          Text(localizedName(s, store.type.name, store.type.nameAr)),
          Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(
                Icons.schedule_rounded,
                size: 16,
                color: theme.colorScheme.onSurfaceVariant,
              ),
              const SizedBox(width: 4),
              Flexible(child: Text(s.prepTime(store.prepTimeMinutes.toInt()))),
            ],
          ),
          if (minimum != null && !isZeroMinor(minimum))
            Text(
              s.minimumOrder(
                formatMoney(
                  minimum,
                  exponent: store.currency.exponent.toInt(),
                  currency: store.currency.code,
                ),
              ),
            ),
        ],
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
    return StatusPill(
      tone: openNow.open
          ? Tone.good
          : openNow.reason == OpenNowDtoReason.busy
          ? Tone.waiting
          : Tone.neutral,
      label: switch (openNow.reason) {
        _ when openNow.open => s.storeOpen,
        OpenNowDtoReason.busy => s.storeBusy,
        OpenNowDtoReason.outsideHours => s.storeClosedNow,
        OpenNowDtoReason.temporarilyClosed => s.storeTemporarilyClosed,
        _ => s.storeUnavailableShort,
      },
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
