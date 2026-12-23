import 'dart:async';

import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/formatting.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/l10n/localized.dart';
import '../../core/routing/gate.dart';
import '../../shared/widgets/async_view.dart';
import '../../shared/widgets/search_field.dart';
import '../home/home_screen.dart' show CartBar, NoAddressPanel;
import '../shop_providers.dart';
import '../stores/store_card.dart';
import '../stores/store_screen.dart' show PrescriptionPill, ProductThumbnail;
import 'recent_searches.dart';
import 'search_provider.dart';

/// The search tab's box, so the shortcut on home can open the tab ready for typing.
final searchFocusProvider = Provider<FocusNode>((ref) {
  final node = FocusNode();
  ref.onDispose(node.dispose);
  return node;
});

/// Search across the stores and products that reach the delivery address (T-CATALOG-006).
class SearchScreen extends ConsumerStatefulWidget {
  const SearchScreen({super.key});

  @override
  ConsumerState<SearchScreen> createState() => _SearchScreenState();
}

class _SearchScreenState extends ConsumerState<SearchScreen> {
  final _text = TextEditingController();

  StoreSearch get _search => ref.read(storeSearchProvider.notifier);

  @override
  void initState() {
    super.initState();
    _text.addListener(() => _search.type(_text.text));
  }

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  void _remember() => unawaited(
    ref
        .read(recentSearchesProvider.notifier)
        .add(ref.read(storeSearchProvider).query),
  );

  void _searchFor(String query) {
    _text.text = query;
    _search.type(query, now: true);
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final state = ref.watch(storeSearchProvider);
    // The tab stays open behind the others: what was found belongs to the old address.
    ref.listen(
      deliveryAddressProvider.select(
        (a) => (
          a.value?.id,
          a.value?.location.lat,
          a.value?.location.lng,
          a.value?.marketId,
        ),
      ),
      (_, _) => _search.retry(),
    );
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
              hint: s.searchHint,
              onSubmitted: (value) {
                _search.type(value, now: true);
                _remember();
              },
            ),
          ),
          Expanded(
            child: AsyncView(
              value: ref.watch(deliveryAddressProvider),
              onRetry: () => ref.invalidate(addressesProvider),
              data: (address) =>
                  address == null ? const NoAddressPanel() : _body(s, state),
            ),
          ),
        ],
      ),
    );
  }

  Widget _body(AppStrings s, SearchState state) => switch (state.feed) {
    null => _Recent(onPick: _searchFor),
    AsyncError(:final error) => ErrorPanel(
      error: error,
      onRetry: _search.retry,
    ),
    AsyncData(value: final feed)
        when feed.results.isEmpty && feed.nextCursor == null =>
      EmptyPanel(title: s.noResultsTitle, message: s.noSearchResults),
    AsyncData(value: final feed) => ListView.builder(
      // A new search starts at the top.
      key: ValueKey(state.query),
      keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
      itemCount: feed.results.length + (feed.nextCursor == null ? 0 : 1),
      itemBuilder: (context, i) => i < feed.results.length
          ? _Result(
              result: feed.results[i],
              query: state.query,
              onOpen: _remember,
            )
          : _more(s, feed),
    ),
    _ => const Center(child: CircularProgressIndicator()),
  };

  /// Built only when the end of the list is near: that is what asks for the next page.
  Widget _more(AppStrings s, SearchFeed feed) {
    final error = feed.moreError;
    if (error != null) {
      return Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          children: [
            Text(failureMessage(error, s), textAlign: TextAlign.center),
            const SizedBox(height: 8),
            FilledButton(onPressed: _search.loadMore, child: Text(s.retry)),
          ],
        ),
      );
    }
    if (!feed.loadingMore) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) unawaited(_search.loadMore());
      });
    }
    return Padding(
      padding: const EdgeInsets.all(12),
      child: Center(
        child: CircularProgressIndicator(semanticsLabel: s.loadingMore),
      ),
    );
  }
}

class _Recent extends ConsumerWidget {
  const _Recent({required this.onPick});

  final ValueChanged<String> onPick;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context);
    final recent = ref.watch(recentSearchesProvider).value ?? const <String>[];
    if (recent.isEmpty) return EmptyPanel(message: s.searchPrompt);
    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
      children: [
        Row(
          children: [
            Expanded(
              child: Semantics(
                header: true,
                child: Text(
                  s.recentSearches,
                  style: Theme.of(context).textTheme.titleLarge,
                ),
              ),
            ),
            TextButton(
              key: const Key('clear-recent'),
              onPressed: ref.read(recentSearchesProvider.notifier).clear,
              child: Text(s.clearRecentSearches),
            ),
          ],
        ),
        const SizedBox(height: WasselSpace.s2),
        Card(
          margin: EdgeInsets.zero,
          clipBehavior: Clip.antiAlias,
          child: Column(
            children: [
              for (final query in recent)
                ListTile(
                  leading: const Icon(Icons.history_rounded),
                  title: Text(query),
                  onTap: () => onPick(query),
                ),
            ],
          ),
        ),
      ],
    );
  }
}

/// A store with its products that matched.
class _Result extends StatelessWidget {
  const _Result({
    required this.result,
    required this.query,
    required this.onOpen,
  });

  final SearchResultDto result;
  final String query;
  final VoidCallback onOpen;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final store = result.store;
    void open(String route) {
      onOpen();
      context.push(route);
    }

    return Padding(
      padding: const EdgeInsets.only(bottom: WasselSpace.s5),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // The cover would push the products that were searched for off the screen.
          StoreCard(
            store: store,
            showCover: result.products.isEmpty,
            onOpen: onOpen,
          ),
          for (final product in result.products)
            Padding(
              padding: const EdgeInsetsDirectional.only(
                start: WasselSpace.s4,
                top: WasselSpace.s2,
              ),
              child: _Product(
                product: product,
                store: store,
                onTap: () => open(Routes.storeProduct(store.id, product.id)),
              ),
            ),
          if (result.moreProducts)
            Align(
              alignment: AlignmentDirectional.centerStart,
              child: TextButton(
                onPressed: () => open(Routes.storeSearch(store.id, query)),
                child: Text(s.moreMatches),
              ),
            ),
        ],
      ),
    );
  }
}

/// One product that matched; it opens in its store.
class _Product extends StatelessWidget {
  const _Product({
    required this.product,
    required this.store,
    required this.onTap,
  });

  final SearchProductDto product;
  final PublicStoreDto store;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final theme = Theme.of(context);
    return Card(
      margin: EdgeInsets.zero,
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        key: Key('result-product-${product.id}'),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(WasselSpace.s3),
          child: Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      localizedName(s, product.name, product.nameAr),
                      style: theme.textTheme.titleSmall,
                    ),
                    // Only sent when the name alone does not say why it is listed.
                    if (product.description case final String description)
                      Text(
                        description,
                        maxLines: 3,
                        overflow: TextOverflow.ellipsis,
                        style: theme.textTheme.bodySmall?.copyWith(
                          color: theme.colorScheme.onSurfaceVariant,
                        ),
                      ),
                    // Under the name, so a long name and large text both fit.
                    Text(
                      formatMoney(
                        product.priceMinor,
                        exponent: store.currency.exponent.toInt(),
                        currency: store.currency.code,
                      ),
                      style: theme.textTheme.titleSmall?.copyWith(
                        color: theme.colorScheme.primary,
                      ),
                    ),
                    if (product.requiresPrescription || !product.available)
                      Padding(
                        padding: const EdgeInsets.only(top: WasselSpace.s2),
                        child: Wrap(
                          spacing: WasselSpace.s2,
                          runSpacing: WasselSpace.s1,
                          children: [
                            if (product.requiresPrescription)
                              const PrescriptionPill(),
                            if (!product.available)
                              StatusPill(label: s.unavailable),
                          ],
                        ),
                      ),
                  ],
                ),
              ),
              if (product.imageUrl case final image?) ...[
                const SizedBox(width: WasselSpace.s3),
                ProductThumbnail(url: image, size: 64),
              ],
            ],
          ),
        ),
      ),
    );
  }
}
