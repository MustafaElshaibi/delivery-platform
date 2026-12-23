import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';
import 'package:dp_mobile_core/formatting.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/l10n/localized.dart';
import '../../shared/widgets/async_view.dart';
import '../../shared/widgets/form_parts.dart';
import '../home/home_screen.dart';
import '../reviews/rating_label.dart';
import '../shop_providers.dart';
import 'store_pictures.dart';

/// One branch's menu: categories, products, and a sheet to choose options and add to the cart.
class StoreScreen extends ConsumerStatefulWidget {
  const StoreScreen({super.key, required this.storeId, this.productId});

  final String storeId;

  /// A product to open once the menu has loaded (from a search result).
  final String? productId;

  @override
  ConsumerState<StoreScreen> createState() => _StoreScreenState();
}

class _StoreScreenState extends ConsumerState<StoreScreen> {
  String? _categoryId;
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
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final store = ref.watch(storeProvider(widget.storeId));
    _openAsked(store.value);
    return Scaffold(
      appBar: AppBar(
        title: Text(
          store.value == null
              ? ''
              : localizedName(s, store.value!.name, store.value!.nameAr),
        ),
      ),
      floatingActionButton: const CartButton(),
      body: AsyncView(
        value: store,
        onRetry: () => ref.invalidate(storeProvider(widget.storeId)),
        data: (store) => Column(
          children: [
            if (store.coverUrl case final cover?)
              StoreCover(
                coverUrl: cover,
                logoUrl: store.logoUrl,
                iconKey: store.type.icon.toJson(),
              ),
            // Without a cover, a logo sits beside the rating.
            if (store.rating != null ||
                (store.coverUrl == null && store.logoUrl != null))
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
                child: Row(
                  spacing: 12,
                  children: [
                    if (store.coverUrl == null && store.logoUrl != null)
                      StoreLogo(
                        url: store.logoUrl,
                        iconKey: store.type.icon.toJson(),
                      ),
                    if (store.rating case final rating?)
                      RatingLabel(rating: rating),
                  ],
                ),
              ),
            _Offers(storeId: widget.storeId),
            if (!store.openNow.open)
              MaterialBanner(
                content: Text(s.storeNotTakingOrders),
                actions: [OpenBadge(openNow: store.openNow)],
              ),
            _Categories(
              storeId: widget.storeId,
              selected: _categoryId,
              onSelect: (id) => setState(() => _categoryId = id),
            ),
            Expanded(
              child: _Products(store: store, categoryId: _categoryId),
            ),
          ],
        ),
      ),
    );
  }
}

/// One short line naming the store's running offers. Nothing when there are none or they could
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
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
      child: Align(
        alignment: AlignmentDirectional.centerStart,
        child: Text(
          s.storeOffers(
            offers.map((o) => localizedName(s, o.name, o.nameAr)).join(' · '),
          ),
          key: const Key('store-offers'),
          maxLines: 2,
          overflow: TextOverflow.ellipsis,
          style: Theme.of(context).textTheme.titleSmall,
        ),
      ),
    );
  }
}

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
    if (categories.isEmpty) return const SizedBox.shrink();
    // As tall as its chips: a fixed height would cut them with large text.
    return SizedBox(
      width: double.infinity,
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
        child: Row(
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
    );
  }
}

class _Products extends ConsumerWidget {
  const _Products({required this.store, required this.categoryId});

  final PublicStoreDto store;
  final String? categoryId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context);
    return AsyncView(
      value: ref.watch(productsProvider(store.id)),
      onRetry: () => ref.invalidate(productsProvider(store.id)),
      data: (products) {
        final shown = categoryId == null
            ? products
            : products.where((p) => p.categoryId == categoryId).toList();
        if (shown.isEmpty) return EmptyPanel(message: s.noProducts);
        return ListView.separated(
          padding: const EdgeInsets.fromLTRB(0, 0, 0, 88),
          itemCount: shown.length,
          separatorBuilder: (_, _) => const Divider(height: 1),
          itemBuilder: (_, i) {
            final p = shown[i];
            final description = p.description;
            final image = p.imageUrl;
            return ListTile(
              // The merchant's picture (T-CATALOG-003); nothing when there is none.
              leading: image == null ? null : ProductThumbnail(url: image),
              title: Text(localizedName(s, p.name, p.nameAr)),
              subtitle: p.requiresPrescription
                  ? Text(s.prescriptionNotSold)
                  : description == null || description.isEmpty
                  ? null
                  : Text(
                      description,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                    ),
              trailing: Text(
                _price(store, p.variants.isEmpty ? p.priceMinor : _lowest(p)),
              ),
              onTap: () => _openProduct(context, store, p),
            );
          },
        );
      },
    );
  }

  /// The cheapest available variant's price, shown as the "from" price in the list.
  static String _lowest(PublicProductDto p) {
    final prices = p.variants
        .where((v) => v.isAvailable)
        .map((v) => BigInt.parse(v.priceMinor));
    if (prices.isEmpty) return p.priceMinor;
    return prices.reduce((a, b) => a < b ? a : b).toString();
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
  bool _busy = false;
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
    setState(() {
      _busy = true;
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
      // Closed meanwhile: popping would take the store page away.
      if (mounted) navigator.pop();
      messenger.showSnackBar(SnackBar(content: Text(s.addedToCart)));
    } on ServerRejection catch (e) {
      // Marked since the menu was loaded: load it again, so the button goes.
      if (e.code == 'PRESCRIPTION_REQUIRED') {
        ref.invalidate(productsProvider(widget.store.id));
      }
      if (e.code == 'CART_STORE_MISMATCH' && !replaceCart && mounted) {
        setState(() => _busy = false);
        if (await _confirmReplace() && mounted) return _add(replaceCart: true);
      } else if (mounted) {
        setState(() => _error = failureMessage(e, s));
      }
    } catch (error) {
      if (mounted) setState(() => _error = failureMessage(error, s));
    } finally {
      if (mounted) setState(() => _busy = false);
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
    return SafeArea(
      child: Padding(
        padding: EdgeInsets.only(
          bottom: MediaQuery.viewInsetsOf(context).bottom,
        ),
        child: ConstrainedBox(
          constraints: BoxConstraints(
            maxHeight: MediaQuery.sizeOf(context).height * 0.85,
          ),
          child: ListView(
            shrinkWrap: true,
            padding: const EdgeInsets.fromLTRB(20, 0, 20, 20),
            children: [
              Text(
                localizedName(s, _p.name, _p.nameAr),
                style: theme.textTheme.titleLarge,
              ),
              if (description != null && description.isNotEmpty) ...[
                const SizedBox(height: 4),
                Text(description),
              ],
              if (_p.variants.isEmpty) ...[
                const SizedBox(height: 8),
                Text(
                  _price(widget.store, _p.priceMinor),
                  style: theme.textTheme.titleMedium,
                ),
              ],
              if (_p.variants.isNotEmpty) ...[
                const SizedBox(height: 12),
                Text(s.chooseOne, style: theme.textTheme.titleSmall),
                RadioGroup<String>(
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
              ],
              for (final g in _p.optionGroups) ...[
                const SizedBox(height: 12),
                Text(
                  localizedName(s, g.name, g.nameAr),
                  style: theme.textTheme.titleSmall,
                ),
                Text(
                  g.minSelect.toInt() == 0
                      ? s.chooseUpTo(g.maxSelect.toInt())
                      : s.chooseRange(g.minSelect.toInt(), g.maxSelect.toInt()),
                  style: theme.textTheme.bodySmall,
                ),
                for (final o in g.options)
                  CheckboxListTile(
                    value: _options[g.id]?.contains(o.id) ?? false,
                    onChanged: o.isAvailable ? (_) => _toggle(g, o.id) : null,
                    title: Text(localizedName(s, o.name, o.nameAr)),
                    subtitle: Text(
                      !o.isAvailable
                          ? s.unavailable
                          : isZeroMinor(o.priceMinor)
                          ? ''
                          : '+ ${_price(widget.store, o.priceMinor)}',
                    ),
                  ),
              ],
              if (_p.requiresPrescription) ...[
                const SizedBox(height: 12),
                Text(
                  s.prescriptionNotSold,
                  key: const Key('prescription-notice'),
                  style: theme.textTheme.titleSmall,
                ),
              ] else ...[
                const SizedBox(height: 12),
                Row(
                  children: [
                    Text(s.quantity),
                    const Spacer(),
                    IconButton(
                      key: const Key('qty-minus'),
                      onPressed: _quantity > 1
                          ? () => setState(() => _quantity--)
                          : null,
                      icon: const Icon(Icons.remove_circle_outline),
                    ),
                    Text('$_quantity', key: const Key('qty')),
                    IconButton(
                      key: const Key('qty-plus'),
                      onPressed: _quantity < 99
                          ? () => setState(() => _quantity++)
                          : null,
                      icon: const Icon(Icons.add_circle_outline),
                    ),
                  ],
                ),
                const SizedBox(height: 8),
                ErrorText(_error),
                FilledButton(
                  key: const Key('add-to-cart'),
                  onPressed: _busy || !_complete ? null : _add,
                  child: _busy
                      ? const SizedBox.square(
                          dimension: 20,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
                      : Text(s.addToCart),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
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
      borderRadius: BorderRadius.circular(8),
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
