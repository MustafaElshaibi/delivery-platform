import 'package:dp_mobile_core/design.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../shared/widgets/async_view.dart';
import '../home/home_screen.dart' show CartBar, NoAddressPanel;
import '../shop_providers.dart';
import '../stores/store_card.dart';
import 'favourite_strings.dart';

/// The customer's favourite stores at the delivery address (T-MOBILE-011).
class FavouritesScreen extends ConsumerWidget {
  const FavouritesScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final f = FavouriteStrings.of(context);
    void retry() => ref
      ..invalidate(addressesProvider)
      ..invalidate(favouriteIdsProvider)
      ..invalidate(favouriteStoresProvider);
    return Scaffold(
      appBar: AppBar(title: Text(f.title)),
      bottomNavigationBar: const CartBar(),
      body: AsyncView(
        value: ref.watch(favouriteStoresProvider),
        onRetry: retry,
        data: (favourites) {
          if (favourites == null) return const NoAddressPanel();
          final (:stores, :marked) = favourites;
          if (marked == 0) {
            return EmptyPanel(
              picture: Bag3D(
                inside: Icon(
                  Icons.favorite_rounded,
                  size: 52,
                  color: Theme.of(context).colorScheme.primary,
                ),
              ),
              title: f.emptyTitle,
              message: f.empty,
            );
          }
          return RefreshIndicator(
            onRefresh: () async {
              ref.invalidate(favouriteIdsProvider);
              // A failure shows on the screen itself.
              await ref
                  .refresh(favouriteStoresProvider.future)
                  .then((_) {}, onError: (_) {});
            },
            child: ListView(
              physics: const AlwaysScrollableScrollPhysics(),
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
              children: [
                for (final store in stores)
                  Padding(
                    key: ValueKey(store.id),
                    padding: const EdgeInsets.only(bottom: WasselSpace.s3),
                    child: StoreCard(store: store),
                  ),
                if (stores.length < marked)
                  Notice(
                    message: stores.isEmpty ? f.noneHere : f.someElsewhere,
                    tone: Tone.neutral,
                  ),
              ],
            ),
          );
        },
      ),
    );
  }
}
