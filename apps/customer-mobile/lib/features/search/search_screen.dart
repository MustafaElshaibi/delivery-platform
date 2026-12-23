import 'dart:async';

import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/formatting.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/l10n/localized.dart';
import '../../core/routing/gate.dart';
import '../../shared/widgets/async_view.dart';
import '../home/home_screen.dart' show CartButton;
import '../stores/store_card.dart';
import '../stores/store_screen.dart' show ProductThumbnail;
import 'recent_searches.dart';
import 'search_provider.dart';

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
    return Scaffold(
      appBar: AppBar(
        title: TextField(
          key: const Key('search-input'),
          controller: _text,
          autofocus: true,
          textInputAction: TextInputAction.search,
          inputFormatters: [LengthLimitingTextInputFormatter(60)],
          onChanged: _search.type,
          onSubmitted: (value) {
            _search.type(value, now: true);
            _remember();
          },
          decoration: InputDecoration(
            hintText: s.searchHint,
            border: InputBorder.none,
          ),
        ),
        actions: [
          if (state.query.isNotEmpty)
            IconButton(
              key: const Key('search-clear'),
              tooltip: s.clearSearch,
              icon: const Icon(Icons.close),
              onPressed: () {
                _text.clear();
                _search.type('');
              },
            ),
        ],
      ),
      floatingActionButton: const CartButton(),
      body: switch (state.feed) {
        null => _Recent(onPick: _searchFor),
        AsyncError(:final error) => ErrorPanel(
          error: error,
          onRetry: _search.retry,
        ),
        AsyncData(value: final feed)
            when feed.results.isEmpty && feed.nextCursor == null =>
          EmptyPanel(message: s.noSearchResults),
        AsyncData(value: final feed) => ListView.builder(
          // A new search starts at the top.
          key: ValueKey(state.query),
          keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
          padding: const EdgeInsets.fromLTRB(12, 8, 12, 88),
          itemCount: feed.results.length + (feed.nextCursor == null ? 0 : 1),
          itemBuilder: (context, i) => i < feed.results.length
              ? _Result(result: feed.results[i], onOpen: _remember)
              : _more(s, feed),
        ),
        _ => const Center(child: CircularProgressIndicator()),
      },
    );
  }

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
      children: [
        ListTile(
          title: Text(
            s.recentSearches,
            style: Theme.of(context).textTheme.titleMedium,
          ),
          trailing: TextButton(
            key: const Key('clear-recent'),
            onPressed: ref.read(recentSearchesProvider.notifier).clear,
            child: Text(s.clearRecentSearches),
          ),
        ),
        for (final query in recent)
          ListTile(
            leading: const Icon(Icons.history),
            title: Text(query),
            onTap: () => onPick(query),
          ),
      ],
    );
  }
}

/// A store card with the products of that store that matched.
class _Result extends StatelessWidget {
  const _Result({required this.result, required this.onOpen});

  final SearchResultDto result;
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
      padding: const EdgeInsets.only(bottom: 8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          StoreCard(store: store, onOpen: onOpen),
          for (final product in result.products)
            ListTile(
              key: Key('result-product-${product.id}'),
              leading: product.imageUrl == null
                  ? null
                  : ProductThumbnail(url: product.imageUrl!, size: 48),
              title: Text(localizedName(s, product.name, product.nameAr)),
              // Price under the name, so a long name and large text both fit.
              subtitle: Text(
                [
                  formatMoney(
                    product.priceMinor,
                    exponent: store.currency.exponent.toInt(),
                    currency: store.currency.code,
                  ),
                  if (product.requiresPrescription) s.prescriptionNotSold,
                  if (!product.available) s.unavailable,
                ].join('\n'),
              ),
              onTap: () => open(Routes.storeProduct(store.id, product.id)),
            ),
          if (result.moreProducts)
            Align(
              alignment: AlignmentDirectional.centerStart,
              child: TextButton(
                onPressed: () => open(Routes.store(store.id)),
                child: Text(s.moreMatches),
              ),
            ),
        ],
      ),
    );
  }
}
