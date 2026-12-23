import 'dart:async';

import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/location/location_source.dart';
import '../shop_providers.dart';
import '../stores/store_repository.dart';

/// How long typing has to rest before the server is asked.
const searchPause = Duration(milliseconds: 400);
const searchMinChars = 2;

/// The pages read so far of one search.
@immutable
class SearchFeed {
  const SearchFeed(
    this.results,
    this.nextCursor, {
    this.loadingMore = false,
    this.moreError,
  });

  final List<SearchResultDto> results;
  final String? nextCursor;
  final bool loadingMore;
  final Object? moreError;
}

/// The text being searched and what the server answered; [feed] is null while there is too
/// little text to search.
@immutable
class SearchState {
  const SearchState([this.query = '', this.feed]);

  final String query;
  final AsyncValue<SearchFeed>? feed;
}

/// Asks once typing rests. A newer text cancels the request on its way, and an older answer
/// never replaces a newer one.
class StoreSearch extends Notifier<SearchState> {
  Timer? _pause;
  CancelToken? _inFlight;

  /// Told apart so an answer that arrives after a newer search is dropped.
  int _generation = 0;
  Future<SearchPage> Function(String? cursor)? _page;

  @override
  SearchState build() {
    ref.onDispose(_stop);
    return const SearchState();
  }

  void _stop() {
    _pause?.cancel();
    _inFlight?.cancel();
    _generation++;
  }

  /// The customer typed. [now] searches without waiting (the keyboard's search key).
  void type(String text, {bool now = false}) {
    final query = text.trim();
    if (query == state.query && !now) return;
    _stop();
    if (query.length < searchMinChars) {
      state = SearchState(query);
      return;
    }
    state = SearchState(query, const AsyncLoading());
    if (now) {
      unawaited(_search(query));
    } else {
      _pause = Timer(searchPause, () => unawaited(_search(query)));
    }
  }

  void retry() => type(state.query, now: true);

  Future<void> _search(String query) async {
    final generation = _generation;
    final token = _inFlight = CancelToken();
    AsyncValue<SearchFeed> answer;
    try {
      final repository = ref.read(storeRepositoryProvider);
      final address = await ref.read(deliveryAddressProvider.future);
      if (generation != _generation) return;
      if (address == null) {
        answer = const AsyncData(SearchFeed([], null));
      } else {
        final point = GeoPoint(
          address.location.lat.toDouble(),
          address.location.lng.toDouble(),
        );
        Future<SearchPage> page(String? cursor) => repository.search(
          point,
          query,
          marketId: address.marketId,
          cursor: cursor,
          cancelToken: token,
        );
        _page = page;
        final first = await page(null);
        answer = AsyncData(SearchFeed(first.results, first.nextCursor));
      }
    } catch (error, stack) {
      answer = AsyncError(error, stack);
    }
    if (ref.mounted && generation == _generation) {
      state = SearchState(query, answer);
    }
  }

  Future<void> loadMore() async {
    final query = state.query;
    final feed = state.feed?.value;
    final cursor = feed?.nextCursor;
    final page = _page;
    if (feed == null || cursor == null || page == null || feed.loadingMore) {
      return;
    }
    final generation = _generation;
    state = SearchState(
      query,
      AsyncData(SearchFeed(feed.results, cursor, loadingMore: true)),
    );
    SearchFeed next;
    try {
      final more = await page(cursor);
      final seen = {for (final r in feed.results) r.store.id};
      next = SearchFeed([
        ...feed.results,
        ...more.results.where((r) => !seen.contains(r.store.id)),
      ], more.nextCursor);
    } catch (error) {
      next = SearchFeed(feed.results, cursor, moreError: error);
    }
    if (ref.mounted && generation == _generation) {
      state = SearchState(query, AsyncData(next));
    }
  }
}

final storeSearchProvider =
    NotifierProvider.autoDispose<StoreSearch, SearchState>(StoreSearch.new);
