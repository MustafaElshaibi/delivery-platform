import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/l10n/localized.dart';
import '../../core/routing/gate.dart';
import '../../shared/widgets/async_view.dart';
import '../home/home_screen.dart' show CartBar;
import '../shop_providers.dart';
import 'store_card.dart';
import 'store_pictures.dart';

/// Keeps a store as a favourite or takes it out (T-MOBILE-011). While the list is unknown a tap
/// reads it again, so the heart never claims something the server has not said.
class FavouriteButton extends ConsumerStatefulWidget {
  const FavouriteButton({super.key, required this.store});

  final PublicStoreDto store;

  @override
  ConsumerState<FavouriteButton> createState() => _FavouriteButtonState();
}

class _FavouriteButtonState extends ConsumerState<FavouriteButton> {
  bool _busy = false;

  Future<void> _set(bool keep) async {
    final s = AppStrings.of(context);
    final messenger = ScaffoldMessenger.of(context);
    setState(() => _busy = true);
    try {
      await ref.read(favouritesProvider.notifier).set(widget.store, keep);
    } catch (error) {
      messenger.showSnackBar(SnackBar(content: Text(failureMessage(error, s))));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final favourites = ref.watch(favouritesProvider);
    final list = favourites.value;
    final kept = list?.any((f) => f.store.id == widget.store.id) ?? false;
    return IconButton(
      key: const Key('favourite'),
      tooltip: kept ? s.favouriteRemove : s.favouriteAdd,
      isSelected: kept,
      onPressed: _busy
          ? null
          : list != null
          ? () => _set(!kept)
          : favourites.hasError
          ? () => ref.invalidate(favouritesProvider)
          : null,
      icon: Icon(kept ? Icons.favorite_rounded : Icons.favorite_border_rounded),
    );
  }
}

/// The favourites that deliver to the chosen address, in one line on the home. Nothing without
/// one, also while loading or offline: the home does not depend on it.
class FavouritesRow extends ConsumerWidget {
  const FavouritesRow({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final here = [
      for (final f
          in ref.watch(favouritesProvider).value ?? const <FavouriteStoreDto>[])
        if (f.delivers ?? true) f.store,
    ];
    if (here.isEmpty) return const SizedBox.shrink();
    final s = AppStrings.of(context);
    final theme = Theme.of(context);
    return Padding(
      padding: const EdgeInsets.only(top: 20),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsetsDirectional.only(start: 16, end: 8),
            child: Row(
              children: [
                Expanded(
                  child: Semantics(
                    header: true,
                    child: Text(
                      s.favourites,
                      style: theme.textTheme.titleLarge,
                    ),
                  ),
                ),
                TextButton(
                  key: const Key('favourites-all'),
                  onPressed: () => context.push(Routes.favourites),
                  child: Text(s.seeAll),
                ),
              ],
            ),
          ),
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: 12),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                for (final store in here.take(10)) _Shortcut(store: store),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _Shortcut extends StatelessWidget {
  const _Shortcut({required this.store});

  final PublicStoreDto store;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final theme = Theme.of(context);
    final open = store.openNow.open;
    return Semantics(
      button: true,
      child: InkWell(
        key: Key('favourite-${store.id}'),
        borderRadius: BorderRadius.circular(WasselRadius.control),
        onTap: () => context.push(Routes.store(store.id)),
        child: Padding(
          padding: const EdgeInsets.all(WasselSpace.s1),
          child: SizedBox(
            width: 64 + MediaQuery.textScalerOf(context).scale(16),
            child: Column(
              children: [
                StoreLogo(
                  url: store.logoUrl,
                  iconKey: store.type.icon.toJson(),
                  size: 64,
                ),
                const SizedBox(height: WasselSpace.s1),
                Text(
                  localizedName(s, store.name, store.nameAr),
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  textAlign: TextAlign.center,
                  style: theme.textTheme.bodySmall,
                ),
                if (!open)
                  Text(
                    s.storeClosedNow,
                    textAlign: TextAlign.center,
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: theme.colorScheme.onSurfaceVariant,
                    ),
                  ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Every favourite, newest first; one that does not deliver to the chosen address says so.
class FavouritesScreen extends ConsumerWidget {
  const FavouritesScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(s.favourites)),
      bottomNavigationBar: const CartBar(),
      body: AsyncView(
        value: ref.watch(favouritesProvider),
        onRetry: () => ref.invalidate(favouritesProvider),
        data: (favourites) => favourites.isEmpty
            ? EmptyPanel(
                title: s.favouritesEmptyTitle,
                message: s.favouritesEmptyBody,
                picture: Icon(
                  Icons.favorite_border_rounded,
                  size: 40,
                  color: context.palette.onTile,
                ),
                action: FilledButton(
                  onPressed: () => context.go(Routes.home),
                  child: Text(s.browseStores),
                ),
              )
            : RefreshIndicator(
                onRefresh: () => ref
                    .refresh(favouritesProvider.future)
                    .then((_) {}, onError: (_) {}),
                child: ListView.separated(
                  padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
                  itemCount: favourites.length,
                  separatorBuilder: (_, _) =>
                      const SizedBox(height: WasselSpace.s3),
                  itemBuilder: (_, i) => Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      StoreCard(store: favourites[i].store),
                      if (favourites[i].delivers == false)
                        Padding(
                          padding: const EdgeInsets.fromLTRB(4, 6, 4, 0),
                          child: Text(
                            s.favouriteNotHere,
                            style: Theme.of(context).textTheme.bodySmall
                                ?.copyWith(
                                  color: Theme.of(context)
                                      .colorScheme
                                      .onSurfaceVariant,
                                ),
                          ),
                        ),
                    ],
                  ),
                ),
              ),
      ),
    );
  }
}
