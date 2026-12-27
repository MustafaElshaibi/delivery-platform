import 'package:dp_mobile_core/design.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../../shared/widgets/async_view.dart';
import '../shop_providers.dart';
import 'store_card.dart';

/// A scrolling list of stores that reads the next page as its end comes into view, with pull to
/// refresh. [header] slivers stay above the list whatever its state. With [openNowOnly] it is the
/// home's "open now" list; otherwise it offers the two filters.
class StoreFeedView extends ConsumerStatefulWidget {
  const StoreFeedView({
    super.key,
    this.kind,
    this.openNowOnly = false,
    this.header = const [],
    required this.onRefresh,
  });

  final String? kind;
  final bool openNowOnly;
  final List<Widget> header;

  /// Reloads what surrounds the list; the list itself is reloaded after it.
  final Future<void> Function() onRefresh;

  @override
  ConsumerState<StoreFeedView> createState() => _StoreFeedViewState();
}

class _StoreFeedViewState extends ConsumerState<StoreFeedView> {
  bool _openNow = false;
  bool _goodOnly = false;

  StoreQuery get _query => (
    kind: widget.kind,
    openNow: widget.openNowOnly || _openNow,
    goodOnly: _goodOnly,
  );

  Future<void> _refresh() async {
    await widget.onRefresh();
    if (!mounted) return;
    // A failure shows in the list itself.
    await ref
        .refresh(storeFeedProvider(_query).future)
        .then((_) {}, onError: (_) {});
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final query = _query;
    return RefreshIndicator(
      onRefresh: _refresh,
      child: CustomScrollView(
        key: PageStorageKey('stores-${widget.kind}-${widget.openNowOnly}'),
        physics: const AlwaysScrollableScrollPhysics(),
        slivers: [
          ...widget.header,
          if (!widget.openNowOnly)
            SliverToBoxAdapter(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
                child: Wrap(
                  spacing: 8,
                  runSpacing: 4,
                  children: [
                    FilterChip(
                      key: const Key('filter-open'),
                      label: Text(s.openNowTitle),
                      selected: _openNow,
                      onSelected: (on) => setState(() => _openNow = on),
                    ),
                    FilterChip(
                      key: const Key('filter-rating'),
                      label: Text(s.fourStars),
                      selected: _goodOnly,
                      onSelected: (on) => setState(() => _goodOnly = on),
                    ),
                  ],
                ),
              ),
            ),
          ..._list(s, query),
        ],
      ),
    );
  }

  List<Widget> _list(AppStrings s, StoreQuery query) {
    Widget fill(Widget child) =>
        SliverFillRemaining(hasScrollBody: false, child: child);
    final value = ref.watch(storeFeedProvider(query));
    return switch (value) {
      AsyncError(:final error) => [
        fill(
          ErrorPanel(
            error: error,
            onRetry: () => ref.invalidate(storeFeedProvider(query)),
          ),
        ),
      ],
      AsyncData(value: final feed)
          when feed.stores.isEmpty && feed.nextCursor == null =>
        [
          fill(
            widget.openNowOnly
                ? EmptyPanel(message: s.nothingOpen)
                : _openNow || _goodOnly
                ? EmptyPanel(
                    message: s.noMatchingStores,
                    action: OutlinedButton(
                      onPressed: () => setState(() {
                        _openNow = false;
                        _goodOnly = false;
                      }),
                      child: Text(s.clearFilters),
                    ),
                  )
                : EmptyPanel(message: s.noStores),
          ),
        ],
      AsyncData(value: final feed) => [
        SliverPadding(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
          sliver: SliverList.builder(
            itemCount: feed.stores.length + (feed.nextCursor == null ? 0 : 1),
            itemBuilder: (context, i) => i < feed.stores.length
                ? Padding(
                    padding: const EdgeInsets.only(bottom: WasselSpace.s3),
                    child: Appear(
                      index: i,
                      child: StoreCard(
                        store: feed.stores[i],
                        // The home's open list names each kind but not "open"; a list of one
                        // kind the other way round.
                        showKind: widget.openNowOnly,
                        showOpen: !widget.openNowOnly,
                      ),
                    ),
                  )
                : _more(s, query, feed),
          ),
        ),
      ],
      _ => const [SliverToBoxAdapter(child: ListSkeleton())],
    };
  }

  /// Built only when the end of the list is near: that is what asks for the next page.
  Widget _more(AppStrings s, StoreQuery query, StoreFeed feed) {
    void load() => ref.read(storeFeedProvider(query).notifier).loadMore();
    final error = feed.moreError;
    if (error != null) {
      return Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          children: [
            Text(failureMessage(error, s), textAlign: TextAlign.center),
            const SizedBox(height: 8),
            FilledButton(onPressed: load, child: Text(s.retry)),
          ],
        ),
      );
    }
    if (!feed.loadingMore) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) load();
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
