import 'dart:async';

import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/l10n/localized.dart';
import '../../core/l10n/text_search.dart';
import '../../core/routing/gate.dart';
import '../../shared/widgets/async_view.dart';
import '../../shared/widgets/search_field.dart';
import '../../shared/widgets/ui.dart';
import '../home/home_screen.dart';
import '../shop_providers.dart';
import '../stores/store_screen.dart';

/// The search tab's box, so the shortcut on home can open the tab ready for typing.
final searchFocusProvider = Provider<FocusNode>((ref) {
  final node = FocusNode();
  ref.onDispose(node.dispose);
  return node;
});

/// Finds stores and dishes among the stores that deliver to the chosen address. The stores are
/// already loaded, so they follow every letter; dishes are asked from the server (T-CATALOG-005)
/// once typing pauses.
class SearchScreen extends ConsumerStatefulWidget {
  const SearchScreen({super.key});

  @override
  ConsumerState<SearchScreen> createState() => _SearchScreenState();
}

class _SearchScreenState extends ConsumerState<SearchScreen> {
  static const _pause = Duration(milliseconds: 400);

  /// What the API accepts.
  static const _shortest = 2;

  final _text = TextEditingController();
  Timer? _timer;

  /// What is typed, and the part of it the server has been asked for.
  String _query = '';
  String _asked = '';

  @override
  void initState() {
    super.initState();
    _text.addListener(_onText);
  }

  @override
  void dispose() {
    _timer?.cancel();
    _text.dispose();
    super.dispose();
  }

  void _onText() {
    final query = _text.text.trim();
    // Moving the cursor also notifies.
    if (query == _query) return;
    _timer?.cancel();
    setState(() => _query = query);
    if (query.length < _shortest) return;
    _timer = Timer(_pause, () => setState(() => _asked = query));
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(s.navSearch)),
      bottomNavigationBar: const CartBar(),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
            child: SearchField(
              controller: _text,
              focusNode: ref.watch(searchFocusProvider),
              hint: s.searchStores,
            ),
          ),
          Expanded(child: BrowseView(stores: (stores) => _results(s, stores))),
        ],
      ),
    );
  }

  Widget _results(AppStrings s, List<PublicStoreDto> stores) {
    final found = [
      for (final store in stores)
        if (matchesSearch(_query, [store.name, store.nameAr])) store,
    ];
    final AsyncValue<List<ProductSearchResultDto>> dishes =
        _query.length < _shortest
        ? const AsyncData([])
        : _asked != _query
        ? const AsyncLoading()
        : ref.watch(productSearchProvider(_query));
    if (found.isEmpty && (dishes.value?.isEmpty ?? false)) {
      return EmptyPanel(title: s.noResultsTitle, message: s.noStoreFound);
    }
    return ListView(
      keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
      children: [
        if (found.isNotEmpty) ...[
          _Heading(_query.isEmpty ? s.storesHere : s.storesFound),
          for (final store in found)
            Padding(
              padding: const EdgeInsets.only(bottom: WasselSpace.s3),
              child: StoreCard(store: store),
            ),
        ],
        ...switch (dishes) {
          AsyncData(:final value) => [
            if (value.isNotEmpty) _Heading(s.dishes),
            for (final result in value)
              _StoreDishes(result: result, query: _query),
          ],
          // The stores above stay usable without the dishes.
          AsyncError(:final error) => [
            Notice(
              icon: Icons.cloud_off_rounded,
              message: failureMessage(error, s),
              action: TextButton(
                onPressed: () => ref.invalidate(productSearchProvider(_query)),
                child: Text(s.retry),
              ),
            ),
          ],
          _ => const [
            Padding(
              padding: EdgeInsets.all(WasselSpace.s5),
              child: Center(child: CircularProgressIndicator()),
            ),
          ],
        },
      ],
    );
  }
}

class _Heading extends StatelessWidget {
  const _Heading(this.text);

  final String text;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(top: 4, bottom: WasselSpace.s3),
    child: Semantics(
      header: true,
      child: Text(text, style: Theme.of(context).textTheme.titleLarge),
    ),
  );
}

/// One store's best matches under its name; the rest are in its menu.
class _StoreDishes extends StatelessWidget {
  const _StoreDishes({required this.result, required this.query});

  final ProductSearchResultDto result;
  final String query;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final store = result.store;
    final more = result.matchCount.toInt() - result.products.length;
    return Padding(
      padding: const EdgeInsets.only(bottom: WasselSpace.s4),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          InkWell(
            borderRadius: BorderRadius.circular(WasselRadius.card),
            onTap: () => context.push(Routes.store(store.id)),
            child: Padding(
              padding: const EdgeInsets.symmetric(
                horizontal: 4,
                vertical: WasselSpace.s3,
              ),
              child: Row(
                children: [
                  StoreTile(kind: store.kind, size: 36),
                  const SizedBox(width: WasselSpace.s3),
                  Expanded(
                    child: Text(
                      localizedName(s, store.name, store.nameAr),
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: Theme.of(context).textTheme.titleMedium,
                    ),
                  ),
                  const SizedBox(width: WasselSpace.s2),
                  Flexible(
                    child: Align(
                      alignment: AlignmentDirectional.centerEnd,
                      child: OpenBadge(openNow: store.openNow),
                    ),
                  ),
                ],
              ),
            ),
          ),
          for (final product in result.products)
            Padding(
              padding: const EdgeInsets.only(bottom: WasselSpace.s2),
              child: ProductCard(store: store, product: product),
            ),
          if (more > 0)
            Align(
              alignment: AlignmentDirectional.centerStart,
              child: TextButton(
                onPressed: () =>
                    context.push(Routes.storeSearch(store.id, query)),
                child: Text(s.moreInStore(more)),
              ),
            ),
        ],
      ),
    );
  }
}
