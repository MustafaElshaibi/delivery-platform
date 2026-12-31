import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/l10n/localized.dart';
import '../../core/routing/gate.dart';
import '../shop_providers.dart';
import '../stores/kind_art.dart';
import '../stores/store_card.dart';
import '../stores/store_pictures.dart';
import '../stores/store_type_icon.dart';
import 'home_strings.dart';

/// Stores with a running offer at the address, to swipe through (T-DESIGN-007). Only stores that
/// take orders now: a closed one is no offer at this moment. Takes no room without any, while
/// they load and when they cannot be read.
class OffersRow extends ConsumerWidget {
  const OffersRow({super.key});

  static const _width = 264.0;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final offers = [
      for (final o
          in ref.watch(offersProvider).value ?? const <StoreWithOfferDto>[])
        if (o.store.openNow.open) o,
    ];
    if (offers.isEmpty) return const SizedBox.shrink();
    return Column(
      key: const Key('home-offers'),
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 24, 16, 12),
          child: Semantics(
            header: true,
            child: Text(
              HomeStrings.of(context).offersNear,
              style: Theme.of(context).textTheme.titleLarge,
            ),
          ),
        ),
        SingleChildScrollView(
          scrollDirection: Axis.horizontal,
          padding: const EdgeInsets.symmetric(horizontal: 16),
          // As high as the highest card, whatever the text size.
          child: IntrinsicHeight(
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                for (final (i, o) in offers.indexed) ...[
                  if (i > 0) const SizedBox(width: WasselSpace.s3),
                  Appear(
                    index: i,
                    from: const Offset(24, 0),
                    child: SizedBox(
                      width: _width,
                      child: Tilt(child: _OfferCard(item: o)),
                    ),
                  ),
                ],
              ],
            ),
          ),
        ),
      ],
    );
  }
}

class _OfferCard extends StatelessWidget {
  const _OfferCard({required this.item});

  final StoreWithOfferDto item;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final theme = Theme.of(context);
    final store = item.store;
    final iconKey = store.type.icon.toJson();
    final cover = store.coverUrl;
    return Card(
      key: Key('offer-${store.id}'),
      margin: EdgeInsets.zero,
      clipBehavior: Clip.antiAlias,
      child: Semantics(
        button: true,
        child: InkWell(
          onTap: () => context.push(Routes.store(store.id)),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              SizedBox(
                height: OffersRow._width / 2,
                child: Stack(
                  fit: StackFit.expand,
                  children: [
                    if (cover != null)
                      StoreCover(coverUrl: cover, iconKey: iconKey)
                    else
                      ColoredBox(
                        color: storeTypeColor(context, iconKey),
                        child: Center(
                          child: KindArt(iconKey: iconKey, size: 92),
                        ),
                      ),
                    if (store.logoUrl != null)
                      PositionedDirectional(
                        start: 12,
                        bottom: 12,
                        child: StoreLogo(
                          url: store.logoUrl,
                          iconKey: iconKey,
                          size: 44,
                        ),
                      ),
                  ],
                ),
              ),
              Padding(
                padding: const EdgeInsets.all(WasselSpace.s3),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    OfferTag(offer: item.offer),
                    const SizedBox(height: WasselSpace.s2),
                    Text(
                      localizedName(s, store.name, store.nameAr),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: theme.textTheme.titleMedium,
                    ),
                    StoreFacts(store: store, showKind: false),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
