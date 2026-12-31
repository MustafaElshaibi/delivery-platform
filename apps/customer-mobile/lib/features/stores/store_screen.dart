import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter/services.dart' show SystemUiOverlayStyle;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/formatting.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/l10n/localized.dart';
import '../../core/l10n/text_search.dart';
import '../reviews/store_reviews.dart';
import '../../shared/widgets/async_view.dart';
import '../../shared/widgets/form_parts.dart';
import '../../shared/widgets/search_field.dart';
import '../../shared/widgets/ui.dart';
import '../favourites/favourite_button.dart';
import '../home/home_screen.dart' show CartBar;
import '../later/later_strings.dart';
import '../shop_providers.dart';
import 'store_card.dart';
import 'store_pictures.dart';

/// One branch's menu: categories, products, and a sheet to choose options and add to the cart.
class StoreScreen extends ConsumerStatefulWidget {
  const StoreScreen({
    super.key,
    required this.storeId,
    this.query,
    this.productId,
  });

  final String storeId;

  /// Opens with the menu searched for this, when given.
  final String? query;

  /// A product to open once the menu has loaded (from a search result).
  final String? productId;

  @override
  ConsumerState<StoreScreen> createState() => _StoreScreenState();
}

class _StoreScreenState extends ConsumerState<StoreScreen> {
  String? _categoryId;

  /// Whether the store's panel has scrolled away, so the bar names the store instead.
  bool _scrolled = false;

  /// While the menu is searched, only the box and what it finds are shown.
  late bool _searching = widget.query != null;
  late final _query = TextEditingController(text: widget.query);

  bool _productOpened = false;

  /// Opens the asked product's sheet, once; a product no longer on the menu just leaves the
  /// menu open.
  void _openAsked(PublicStoreDto? store) {
    final productId = widget.productId;
    if (productId == null || _productOpened || store == null) return;
    final products = ref.watch(productsProvider(widget.storeId)).value;
    if (products == null) return;
    _productOpened = true;
    final product = products.where((p) => p.id == productId).firstOrNull;
    if (product == null) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _openProduct(context, store, product);
    });
  }

  @override
  void dispose() {
    _query.dispose();
    super.dispose();
  }

  void _search(bool on) => setState(() {
    _searching = on;
    _scrolled = false;
    _query.clear();
  });

  bool _onScroll(ScrollNotification n) {
    if (n.metrics.axis == Axis.vertical) {
      final scrolled = n.metrics.pixels > 90;
      if (scrolled != _scrolled) setState(() => _scrolled = scrolled);
    }
    return false;
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final palette = context.palette;
    final store = ref.watch(storeProvider(widget.storeId));
    final loaded = store.value;
    _openAsked(loaded);
    if (_searching && loaded != null) {
      return PopScope(
        // Back closes the search before it leaves the store.
        canPop: false,
        onPopInvokedWithResult: (didPop, _) {
          if (!didPop) _search(false);
        },
        child: Scaffold(
          appBar: AppBar(
            leading: BackButton(onPressed: () => _search(false)),
            titleSpacing: 0,
            toolbarHeight: 40 + MediaQuery.textScalerOf(context).scale(28),
            title: Padding(
              padding: const EdgeInsetsDirectional.only(end: 16),
              child: SearchField(
                controller: _query,
                hint: s.searchMenu,
                // The keyboard would hide the results a link has already asked for.
                autofocus: widget.query == null,
              ),
            ),
          ),
          bottomNavigationBar: const CartBar(),
          body: ValueListenableBuilder(
            valueListenable: _query,
            builder: (_, value, _) => CustomScrollView(
              keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
              slivers: [
                _Products(store: loaded, categoryId: null, query: value.text),
              ],
            ),
          ),
        ),
      );
    }
    return Scaffold(
      appBar: AppBar(
        actions: [
          if (loaded != null) FavouriteButton(storeId: widget.storeId),
          if (loaded != null)
            IconButton(
              key: const Key('search-menu'),
              tooltip: s.searchMenu,
              onPressed: () => _search(true),
              icon: const Icon(Icons.search_rounded),
            ),
        ],
        backgroundColor: palette.header,
        foregroundColor: palette.onHeader,
        systemOverlayStyle: SystemUiOverlayStyle.light,
        title: loaded == null || !_scrolled
            ? null
            : Text(
                localizedName(s, loaded.name, loaded.nameAr),
                style: Theme.of(context).textTheme.titleLarge?.copyWith(
                  color: palette.onHeader,
                  fontWeight: FontWeight.w700,
                ),
              ),
      ),
      bottomNavigationBar: const CartBar(),
      body: AsyncView(
        value: store,
        onRetry: () => ref.invalidate(storeProvider(widget.storeId)),
        data: (store) => NotificationListener<ScrollNotification>(
          onNotification: _onScroll,
          child: CustomScrollView(
            slivers: [
              SliverToBoxAdapter(child: _StoreHead(store: store)),
              SliverToBoxAdapter(child: _Offers(storeId: widget.storeId)),
              if (!store.openNow.open)
                SliverToBoxAdapter(child: _ClosedNotice(storeId: store.id)),
              _Categories(
                storeId: widget.storeId,
                selected: _categoryId,
                onSelect: (id) => setState(() => _categoryId = id),
              ),
              _Products(store: store, categoryId: _categoryId),
            ],
          ),
        ),
      ),
    );
  }
}

/// The store's name and facts on a panel that hangs over its cover photo, or over the
/// brand-coloured top when it has none.
class _StoreHead extends StatelessWidget {
  const _StoreHead({required this.store});

  final PublicStoreDto store;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final cover = store.coverUrl;
    final iconKey = store.type.icon.toJson();
    // The photo keeps its shape; the panel covers its lower edge.
    final photo = cover == null ? 0.0 : MediaQuery.sizeOf(context).width / 2;
    return Stack(
      children: [
        if (cover != null)
          _MovingCover(
            height: photo,
            child: StoreCover(coverUrl: cover, iconKey: iconKey),
          )
        else
          Container(
            height: 72,
            decoration: BoxDecoration(
              color: context.palette.header,
              borderRadius: const BorderRadius.vertical(
                bottom: Radius.circular(WasselRadius.sheet),
              ),
            ),
          ),
        Padding(
          padding: EdgeInsets.fromLTRB(
            16,
            cover == null ? 4 : photo - 32,
            16,
            0,
          ),
          child: Panel(
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                StoreLogo(url: store.logoUrl, iconKey: iconKey, size: 64),
                const SizedBox(width: WasselSpace.s4),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Semantics(
                        header: true,
                        child: Text(
                          localizedName(s, store.name, store.nameAr),
                          style: Theme.of(context).textTheme.titleLarge,
                        ),
                      ),
                      const SizedBox(height: 2),
                      StoreFacts(store: store),
                      const SizedBox(height: WasselSpace.s2),
                      Wrap(
                        spacing: WasselSpace.s3,
                        crossAxisAlignment: WrapCrossAlignment.center,
                        children: [
                          OpenBadge(openNow: store.openNow),
                          if (store.rating != null)
                            TextButton.icon(
                              key: const Key('store-reviews'),
                              onPressed: () =>
                                  showStoreReviews(context, store.id),
                              style: TextButton.styleFrom(
                                padding: EdgeInsets.zero,
                                alignment: AlignmentDirectional.centerStart,
                              ),
                              icon: const Icon(
                                Icons.reviews_outlined,
                                size: 20,
                              ),
                              label: Text(ReviewListStrings.of(context).open),
                            ),
                        ],
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}

/// The cover photo stays a little behind as the page moves up, and grows when it is pulled down.
class _MovingCover extends StatelessWidget {
  const _MovingCover({required this.height, required this.child});

  final double height;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final position = Scrollable.maybeOf(context)?.position;
    final cover = SizedBox(height: height, child: child);
    if (position == null || !motionAllowed(context)) return cover;
    return AnimatedBuilder(
      animation: position,
      child: cover,
      builder: (context, child) {
        final moved = position.pixels;
        return Transform.scale(
          scale: moved < 0 ? 1 - moved / height : 1,
          alignment: Alignment.bottomCenter,
          child: ClipRect(
            child: Transform.translate(
              offset: Offset(0, moved.clamp(0, height) * 0.4),
              child: child,
            ),
          ),
        );
      },
    );
  }
}

/// Why the store takes no order for now; when it offers later times, that one can be placed.
class _ClosedNotice extends ConsumerWidget {
  const _ClosedNotice({required this.storeId});

  final String storeId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context);
    // Unknown (loading, failed, an older server) reads as not offered.
    final later = ref.watch(laterWindowsProvider(storeId)).value;
    final takesLater =
        later != null && later.offered && later.windows.isNotEmpty;
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
      child: Notice(
        key: const Key('store-closed-notice'),
        icon: Icons.schedule_rounded,
        message: takesLater
            ? LaterStrings.of(s.locale.languageCode).closedTakesLater
            : s.storeNotTakingOrders,
      ),
    );
  }
}

/// Names the store's running offers. Nothing when there are none or they could
/// not be read: the menu does not depend on it.
class _Offers extends ConsumerWidget {
  const _Offers({required this.storeId});

  final String storeId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context);
    final offers = ref.watch(storeOffersProvider(storeId)).value;
    if (offers == null || offers.isEmpty) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
      child: Notice(
        key: const Key('store-offers'),
        icon: Icons.local_offer_outlined,
        tone: Tone.good,
        message: s.storeOffers(
          offers.map((o) => localizedName(s, o.name, o.nameAr)).join(' · '),
        ),
      ),
    );
  }
}

/// The menu's categories; they stay at the top while the menu scrolls.
class _Categories extends ConsumerWidget {
  const _Categories({
    required this.storeId,
    required this.selected,
    required this.onSelect,
  });

  final String storeId;
  final String? selected;
  final ValueChanged<String?> onSelect;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context);
    final categories =
        ref.watch(categoriesProvider(storeId)).value ??
        const <PublicCategoryDto>[];
    if (categories.isEmpty) {
      return const SliverToBoxAdapter(child: SizedBox(height: 8));
    }
    return SliverPersistentHeader(
      pinned: true,
      delegate: _PinnedBar(
        height: 44 + MediaQuery.textScalerOf(context).scale(20),
        child: ColoredBox(
          color: Theme.of(context).scaffoldBackgroundColor,
          child: ListView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
            children: [
              ChoiceChip(
                label: Text(s.allCategories),
                selected: selected == null,
                onSelected: (_) => onSelect(null),
              ),
              for (final c in categories) ...[
                const SizedBox(width: 8),
                ChoiceChip(
                  label: Text(localizedName(s, c.name, c.nameAr)),
                  selected: selected == c.id,
                  onSelected: (_) => onSelect(c.id),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

class _PinnedBar extends SliverPersistentHeaderDelegate {
  const _PinnedBar({required this.height, required this.child});

  final double height;
  final Widget child;

  @override
  double get minExtent => height;

  @override
  double get maxExtent => height;

  @override
  Widget build(BuildContext context, double shrinkOffset, bool overlaps) =>
      SizedBox.expand(child: child);

  @override
  bool shouldRebuild(_PinnedBar old) =>
      old.height != height || old.child != child;
}

class _Products extends ConsumerWidget {
  const _Products({
    required this.store,
    required this.categoryId,
    this.query = '',
  });

  final PublicStoreDto store;
  final String? categoryId;
  final String query;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context);
    final products = ref.watch(productsProvider(store.id));
    final all = products.value;
    final shown = all
        ?.where(
          (p) =>
              (categoryId == null || p.categoryId == categoryId) &&
              matchesSearch(query, [p.name, p.nameAr, p.description]),
        )
        .toList();
    if (shown == null || shown.isEmpty || products.hasError) {
      return SliverFillRemaining(
        hasScrollBody: false,
        child: AsyncView(
          value: products,
          onRetry: () => ref.invalidate(productsProvider(store.id)),
          data: (all) => all.isEmpty || query.isEmpty
              ? EmptyPanel(message: s.noProducts)
              : EmptyPanel(title: s.noResultsTitle, message: s.noProductFound),
        ),
      );
    }
    return SliverPadding(
      padding: const EdgeInsets.fromLTRB(16, 4, 16, 24),
      sliver: SliverList.separated(
        itemCount: shown.length,
        separatorBuilder: (_, _) => const SizedBox(height: WasselSpace.s3),
        itemBuilder: (_, i) => ProductCard(store: store, product: shown[i]),
      ),
    );
  }
}

/// One product: name, description and price beside its picture, if the merchant gave one.
class ProductCard extends StatelessWidget {
  const ProductCard({super.key, required this.store, required this.product});

  final PublicStoreDto store;
  final PublicProductDto product;

  /// The cheapest available variant's price; null when none is available.
  String? get _lowest {
    final prices = product.variants
        .where((v) => v.isAvailable)
        .map((v) => BigInt.parse(v.priceMinor));
    if (prices.isEmpty) return null;
    return prices.reduce((a, b) => a < b ? a : b).toString();
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final theme = Theme.of(context);
    final description = product.description;
    final image = product.imageUrl;
    final lowest = _lowest;
    final price = _price(store, lowest ?? product.priceMinor);
    // The whole card opens the product; the plus only shows that something can be added.
    final plus = product.requiresPrescription
        ? null
        : ExcludeSemantics(
            child: Container(
              width: 36,
              height: 36,
              decoration: BoxDecoration(
                color: theme.colorScheme.primary,
                shape: BoxShape.circle,
                border: Border.all(color: theme.colorScheme.surface, width: 2),
              ),
              child: Icon(
                Icons.add_rounded,
                size: 20,
                color: theme.colorScheme.onPrimary,
              ),
            ),
          );
    return Card(
      margin: EdgeInsets.zero,
      child: InkWell(
        onTap: () => _openProduct(context, store, product),
        child: Padding(
          padding: const EdgeInsets.all(WasselSpace.s3),
          child: Row(
            children: [
              Expanded(
                child: Padding(
                  padding: const EdgeInsetsDirectional.fromSTEB(4, 2, 12, 2),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        localizedName(s, product.name, product.nameAr),
                        style: theme.textTheme.titleMedium,
                      ),
                      if (description != null && description.isNotEmpty)
                        Text(
                          description,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: theme.textTheme.bodySmall?.copyWith(
                            color: theme.colorScheme.onSurfaceVariant,
                          ),
                        ),
                      const SizedBox(height: WasselSpace.s2),
                      Text(
                        product.variants.length > 1 && lowest != null
                            ? s.fromPrice(price)
                            : price,
                        style: theme.textTheme.titleSmall?.copyWith(
                          color: theme.colorScheme.primary,
                        ),
                      ),
                      if (product.requiresPrescription) ...[
                        const SizedBox(height: WasselSpace.s2),
                        const PrescriptionPill(),
                      ],
                    ],
                  ),
                ),
              ),
              if (image == null)
                ?plus
              else
                Stack(
                  children: [
                    // The merchant's picture (T-CATALOG-003).
                    ProductThumbnail(url: image, size: 104),
                    if (plus != null)
                      PositionedDirectional(end: 6, bottom: 6, child: plus),
                  ],
                ),
            ],
          ),
        ),
      ),
    );
  }
}

void _openProduct(
  BuildContext context,
  PublicStoreDto store,
  PublicProductDto product,
) {
  showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    showDragHandle: true,
    builder: (_) => ProductSheet(store: store, product: product),
  );
}

String _price(PublicStoreDto store, String minor) => formatMoney(
  minor,
  exponent: store.currency.exponent.toInt(),
  currency: store.currency.code,
);

/// Choose a variant, options and quantity, then add to the cart. The app checks only what it
/// needs to enable the button (a variant chosen, each group's minimum); the server validates
/// the whole selection and refuses with `INVALID_SELECTION` otherwise.
class ProductSheet extends ConsumerStatefulWidget {
  const ProductSheet({super.key, required this.store, required this.product});

  final PublicStoreDto store;
  final PublicProductDto product;

  @override
  ConsumerState<ProductSheet> createState() => _ProductSheetState();
}

class _ProductSheetState extends ConsumerState<ProductSheet> {
  String? _variantId;
  final Map<String, Set<String>> _options = {};
  int _quantity = 1;
  MorphState _adding = MorphState.ready;
  String? _error;

  PublicProductDto get _p => widget.product;

  @override
  void initState() {
    super.initState();
    final available = _p.variants.where((v) => v.isAvailable);
    if (available.length == 1) _variantId = available.first.id;
  }

  bool get _complete =>
      (_p.variants.isEmpty || _variantId != null) &&
      _p.optionGroups.every(
        (g) => (_options[g.id]?.length ?? 0) >= g.minSelect.toInt(),
      );

  void _toggle(PublicOptionGroupDto g, String optionId) {
    final chosen = _options.putIfAbsent(g.id, () => <String>{});
    setState(() {
      if (g.maxSelect.toInt() == 1) {
        chosen
          ..clear()
          ..add(optionId);
      } else if (!chosen.remove(optionId) &&
          chosen.length < g.maxSelect.toInt()) {
        chosen.add(optionId);
      }
    });
  }

  Future<void> _add({bool replaceCart = false}) async {
    final s = AppStrings.of(context);
    final navigator = Navigator.of(context);
    final messenger = ScaffoldMessenger.of(context);
    final sheet = ModalRoute.of(context);
    setState(() {
      _adding = MorphState.busy;
      _error = null;
    });
    try {
      await ref
          .read(cartProvider.notifier)
          .add(
            storeId: widget.store.id,
            productId: _p.id,
            variantId: _variantId,
            optionIds: [for (final ids in _options.values) ...ids],
            quantity: _quantity,
            replaceCart: replaceCart,
          );
      if (mounted && motionAllowed(context)) {
        setState(() => _adding = MorphState.done);
        await Future<void>.delayed(MorphButton.showDone);
      }
      // Closed meanwhile: popping would take the store page away.
      if (mounted && (sheet?.isCurrent ?? true)) navigator.pop();
      messenger.showSnackBar(SnackBar(content: Text(s.addedToCart)));
    } on ServerRejection catch (e) {
      // Marked since the menu was loaded: load it again, so the button goes.
      if (e.code == 'PRESCRIPTION_REQUIRED') {
        ref.invalidate(productsProvider(widget.store.id));
      }
      if (e.code == 'CART_STORE_MISMATCH' && !replaceCart && mounted) {
        setState(() => _adding = MorphState.ready);
        if (await _confirmReplace() && mounted) return _add(replaceCart: true);
      } else if (mounted) {
        setState(() => _error = failureMessage(e, s));
      }
    } catch (error) {
      if (mounted) setState(() => _error = failureMessage(error, s));
    } finally {
      // Once added the tick stays while the sheet goes.
      if (mounted && _adding != MorphState.done) {
        setState(() => _adding = MorphState.ready);
      }
    }
  }

  Future<bool> _confirmReplace() async {
    final s = AppStrings.of(context);
    final answer = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(s.replaceCartTitle),
        content: Text(s.replaceCartBody),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: Text(s.cancel),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(context, true),
            child: Text(s.replaceCartConfirm),
          ),
        ],
      ),
    );
    return answer ?? false;
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final theme = Theme.of(context);
    final description = _p.description;
    final image = _p.imageUrl;
    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: ConstrainedBox(
        constraints: BoxConstraints(
          maxHeight: MediaQuery.sizeOf(context).height * 0.85,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Flexible(
              child: ListView(
                shrinkWrap: true,
                padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
                children: [
                  if (image != null) ...[
                    ProductPhoto(url: image),
                    const SizedBox(height: WasselSpace.s4),
                  ],
                  Text(
                    localizedName(s, _p.name, _p.nameAr),
                    style: theme.textTheme.titleLarge,
                  ),
                  if (description != null && description.isNotEmpty)
                    Text(
                      description,
                      style: theme.textTheme.bodyMedium?.copyWith(
                        color: theme.colorScheme.onSurfaceVariant,
                      ),
                    ),
                  if (_p.variants.isEmpty) ...[
                    const SizedBox(height: WasselSpace.s2),
                    Text(
                      _price(widget.store, _p.priceMinor),
                      style: theme.textTheme.titleMedium?.copyWith(
                        color: theme.colorScheme.primary,
                      ),
                    ),
                  ],
                  if (_p.variants.isNotEmpty) ...[
                    const SizedBox(height: WasselSpace.s4),
                    _Choices(
                      title: s.chooseOne,
                      child: RadioGroup<String>(
                        groupValue: _variantId,
                        onChanged: (v) => setState(() => _variantId = v),
                        child: Column(
                          children: [
                            for (final v in _p.variants)
                              RadioListTile<String>(
                                value: v.id,
                                enabled: v.isAvailable,
                                title: Text(localizedName(s, v.name, v.nameAr)),
                                subtitle: Text(
                                  v.isAvailable
                                      ? _price(widget.store, v.priceMinor)
                                      : s.unavailable,
                                ),
                              ),
                          ],
                        ),
                      ),
                    ),
                  ],
                  for (final g in _p.optionGroups) ...[
                    const SizedBox(height: WasselSpace.s4),
                    _Choices(
                      title: localizedName(s, g.name, g.nameAr),
                      hint: g.minSelect.toInt() == 1 && g.maxSelect.toInt() == 1
                          ? s.chooseOne
                          : g.minSelect.toInt() == 0
                          ? s.chooseUpTo(g.maxSelect.toInt())
                          : s.chooseRange(
                              g.minSelect.toInt(),
                              g.maxSelect.toInt(),
                            ),
                      child: Column(
                        children: [
                          for (final o in g.options)
                            CheckboxListTile(
                              value: _options[g.id]?.contains(o.id) ?? false,
                              onChanged: o.isAvailable
                                  ? (_) => _toggle(g, o.id)
                                  : null,
                              title: Text(localizedName(s, o.name, o.nameAr)),
                              subtitle: !o.isAvailable
                                  ? Text(s.unavailable)
                                  : isZeroMinor(o.priceMinor)
                                  ? null
                                  : Text(
                                      '+ ${_price(widget.store, o.priceMinor)}',
                                    ),
                            ),
                        ],
                      ),
                    ),
                  ],
                ],
              ),
            ),
            if (_p.requiresPrescription)
              ActionBar(
                children: [
                  Notice(
                    key: const Key('prescription-notice'),
                    icon: Icons.medical_information_outlined,
                    message: s.prescriptionNotSold,
                  ),
                ],
              )
            else
              ActionBar(
                children: [
                  ErrorText(_error),
                  Row(
                    children: [
                      Semantics(
                        label: s.quantity,
                        container: true,
                        child: QuantityStepper(
                          quantity: _quantity,
                          lessKey: const Key('qty-minus'),
                          moreKey: const Key('qty-plus'),
                          numberKey: const Key('qty'),
                          onLess: _quantity > 1
                              ? () => setState(() => _quantity--)
                              : null,
                          onMore: _quantity < 99
                              ? () => setState(() => _quantity++)
                              : null,
                        ),
                      ),
                      const SizedBox(width: WasselSpace.s3),
                      Expanded(
                        child: MorphButton(
                          key: const Key('add-to-cart'),
                          label: s.addToCart,
                          state: _adding,
                          onPressed: _complete ? _add : null,
                        ),
                      ),
                    ],
                  ),
                ],
              ),
          ],
        ),
      ),
    );
  }
}

/// Says that a product is listed but not sold in the app (D-069).
class PrescriptionPill extends StatelessWidget {
  const PrescriptionPill({super.key});

  @override
  Widget build(BuildContext context) => StatusPill(
    label: AppStrings.of(context).prescriptionNotSold,
    tone: Tone.waiting,
  );
}

/// One set of choices in the product sheet.
class _Choices extends StatelessWidget {
  const _Choices({required this.title, required this.child, this.hint});

  final String title;
  final String? hint;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Card(
      margin: EdgeInsets.zero,
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: WasselSpace.s3),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: WasselSpace.s4),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(title, style: theme.textTheme.titleMedium),
                  if (hint case final hint?)
                    Text(
                      hint,
                      style: theme.textTheme.bodySmall?.copyWith(
                        color: theme.colorScheme.onSurfaceVariant,
                      ),
                    ),
                ],
              ),
            ),
            child,
          ],
        ),
      ),
    );
  }
}

/// The product's picture across the sheet; nothing in its place if it cannot be loaded.
class ProductPhoto extends StatelessWidget {
  const ProductPhoto({super.key, required this.url});

  final String url;

  @override
  Widget build(BuildContext context) => ClipRRect(
    borderRadius: BorderRadius.circular(WasselRadius.card),
    child: Image.network(
      url,
      height: 200,
      width: double.infinity,
      fit: BoxFit.cover,
      cacheWidth:
          (MediaQuery.sizeOf(context).width *
                  MediaQuery.devicePixelRatioOf(context))
              .round(),
      loadingBuilder: (_, child, progress) => progress == null
          ? child
          : ColoredBox(
              color: context.palette.sunken,
              child: const SizedBox(height: 200, width: double.infinity),
            ),
      errorBuilder: (_, _, _) => const SizedBox.shrink(),
      semanticLabel: '',
    ),
  );
}

/// A product picture in the list: square, rounded, a plain box while it loads or if it fails
/// (the menu never breaks because of a picture).
class ProductThumbnail extends StatelessWidget {
  const ProductThumbnail({super.key, required this.url, this.size = 56});

  final String url;
  final double size;

  @override
  Widget build(BuildContext context) {
    final placeholder = ColoredBox(
      color: Theme.of(context).colorScheme.surfaceContainerHighest,
      child: SizedBox.square(dimension: size),
    );
    return ClipRRect(
      borderRadius: BorderRadius.circular(WasselRadius.control),
      child: Image.network(
        url,
        width: size,
        height: size,
        fit: BoxFit.cover,
        cacheWidth: (size * MediaQuery.devicePixelRatioOf(context)).round(),
        loadingBuilder: (_, child, progress) =>
            progress == null ? child : placeholder,
        errorBuilder: (_, _, _) => placeholder,
        semanticLabel: '',
      ),
    );
  }
}
