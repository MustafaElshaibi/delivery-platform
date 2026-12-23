import 'dart:convert';

import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/providers.dart';

/// Where the recent searches are kept: on this device only.
final recentSearchStoreProvider = Provider<ValueStore>(
  (ref) => SecureValueStore('recent_searches'),
);

const maxRecentSearches = 8;

/// The signed-in customer's last searches, newest first. Another account on the same device
/// never sees them.
class RecentSearches extends AsyncNotifier<List<String>> {
  String? _owner;

  @override
  Future<List<String>> build() async {
    _owner = ref.watch(profileProvider.select((me) => me.value?.id));
    final raw = await ref.watch(recentSearchStoreProvider).read();
    if (raw == null || _owner == null) return const [];
    try {
      final saved = jsonDecode(raw) as Map<String, Object?>;
      if (saved['owner'] != _owner) return const [];
      return (saved['items']! as List<Object?>).cast<String>();
    } on Object {
      return const [];
    }
  }

  Future<void> add(String query) async {
    final text = query.trim();
    final owner = _owner;
    if (text.isEmpty || owner == null) return;
    final items = [
      text,
      ...(state.value ?? const <String>[]).where((q) => q != text),
    ].take(maxRecentSearches).toList();
    state = AsyncData(items);
    await ref
        .read(recentSearchStoreProvider)
        .write(jsonEncode({'owner': owner, 'items': items}));
  }

  Future<void> clear() async {
    state = const AsyncData([]);
    await ref.read(recentSearchStoreProvider).write(null);
  }
}

final recentSearchesProvider =
    AsyncNotifierProvider<RecentSearches, List<String>>(RecentSearches.new);
