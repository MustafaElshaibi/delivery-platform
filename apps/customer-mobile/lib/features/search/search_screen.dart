import 'package:dp_mobile_core/design.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/l10n/text_search.dart';
import '../../shared/widgets/async_view.dart';
import '../../shared/widgets/search_field.dart';
import '../home/home_screen.dart';

/// The search tab's box, so the shortcut on home can open the tab ready for typing.
final searchFocusProvider = Provider<FocusNode>((ref) {
  final node = FocusNode();
  ref.onDispose(node.dispose);
  return node;
});

/// Finds a store by name among those that deliver to the chosen address. Home has already loaded
/// them, so results follow every letter without asking the server again.
class SearchScreen extends ConsumerStatefulWidget {
  const SearchScreen({super.key});

  @override
  ConsumerState<SearchScreen> createState() => _SearchScreenState();
}

class _SearchScreenState extends ConsumerState<SearchScreen> {
  final _query = TextEditingController();

  @override
  void dispose() {
    _query.dispose();
    super.dispose();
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
              controller: _query,
              focusNode: ref.watch(searchFocusProvider),
              hint: s.searchStores,
            ),
          ),
          Expanded(
            child: BrowseView(
              stores: (stores) => ValueListenableBuilder(
                valueListenable: _query,
                builder: (context, value, _) {
                  final query = value.text.trim();
                  final found = [
                    for (final store in stores)
                      if (matchesSearch(query, [store.name, store.nameAr]))
                        store,
                  ];
                  if (found.isEmpty) {
                    return EmptyPanel(
                      title: s.noResultsTitle,
                      message: s.noStoreFound,
                    );
                  }
                  return ListView.separated(
                    keyboardDismissBehavior:
                        ScrollViewKeyboardDismissBehavior.onDrag,
                    padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
                    itemCount: found.length + 1,
                    separatorBuilder: (_, _) =>
                        const SizedBox(height: WasselSpace.s3),
                    itemBuilder: (_, i) => i == 0
                        ? Semantics(
                            header: true,
                            liveRegion: true,
                            child: Text(
                              query.isEmpty
                                  ? s.storesHere
                                  : s.searchResults(found.length),
                              style: Theme.of(context).textTheme.titleMedium,
                            ),
                          )
                        : StoreCard(store: found[i - 1]),
                  );
                },
              ),
            ),
          ),
        ],
      ),
    );
  }
}
