import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/formatting.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/l10n/localized.dart';
import '../orders/arrival_time.dart';
import '../../core/routing/gate.dart';
import '../reviews/rating_label.dart';
import '../shop_providers.dart';
import 'store_pictures.dart';

/// A store in a list: its cover above the facts when it has one, or a row with its logo. What it
/// says about taking orders is what the server computed. A list that already says the kind or
/// that its stores are open leaves that out of the card.
class StoreCard extends StatelessWidget {
  const StoreCard({
    super.key,
    required this.store,
    this.showKind = true,
    this.showOpen = true,
    this.showCover = true,
    this.onOpen,
  });

  final PublicStoreDto store;
  final bool showKind;

  /// False where the list is of open stores. A closed store always says so.
  final bool showOpen;

  /// False where the card heads something else, as in search results.
  final bool showCover;

  /// Told when the customer opens the store from this card.
  final VoidCallback? onOpen;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final theme = Theme.of(context);
    final cover = showCover ? store.coverUrl : null;
    final iconKey = store.type.icon.toJson();
    final open = store.openNow.open;
    final opens = open ? null : store.opensNext;
    final facts = Padding(
      padding: const EdgeInsets.all(WasselSpace.s3),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (cover == null || store.logoUrl != null) ...[
            StoreLogo(
              url: store.logoUrl,
              iconKey: iconKey,
              size: !showCover || cover != null ? 56 : 84,
            ),
            SizedBox(width: cover == null ? WasselSpace.s4 : WasselSpace.s3),
          ],
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  localizedName(s, store.name, store.nameAr),
                  style: theme.textTheme.titleMedium,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                ),
                const SizedBox(height: 2),
                StoreFacts(store: store, showKind: showKind),
                StoreOffer(storeId: store.id),
                if (showOpen || !open) ...[
                  const SizedBox(height: WasselSpace.s2),
                  Wrap(
                    spacing: WasselSpace.s2,
                    runSpacing: 2,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    children: [
                      OpenBadge(openNow: store.openNow),
                      if (opens != null)
                        Text(
                          s.opensAt(
                            inDays: opens.inDays.toInt(),
                            dayOfWeek: opens.dayOfWeek.toInt(),
                            time: opens.time,
                          ),
                          style: theme.textTheme.bodySmall,
                        ),
                    ],
                  ),
                ],
              ],
            ),
          ),
        ],
      ),
    );
    return Card(
      margin: EdgeInsets.zero,
      clipBehavior: Clip.antiAlias,
      child: Semantics(
        button: true,
        child: InkWell(
          onTap: () {
            onOpen?.call();
            context.push(Routes.store(store.id));
          },
          child: cover == null
              ? facts
              : Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    StoreCover(coverUrl: cover, iconKey: iconKey),
                    facts,
                  ],
                ),
        ),
      ),
    );
  }
}

/// The running offer of a store in a list, when there is one.
class StoreOffer extends ConsumerWidget {
  const StoreOffer({super.key, required this.storeId});

  final String storeId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final offer = ref
        .watch(offersProvider)
        .value
        ?.where((o) => o.store.id == storeId)
        .firstOrNull
        ?.offer;
    if (offer == null) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.only(top: WasselSpace.s2),
      child: OfferTag(offer: offer),
    );
  }
}

/// The name a store gave its offer, on the honey colour of offers.
class OfferTag extends StatelessWidget {
  const OfferTag({super.key, required this.offer});

  final PublicStoreOfferDto offer;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return DecoratedBox(
      decoration: BoxDecoration(
        color: palette.accent,
        borderRadius: BorderRadius.circular(WasselRadius.sm),
      ),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(Icons.local_offer_rounded, size: 15, color: palette.onAccent),
            const SizedBox(width: 5),
            Flexible(
              child: Text(
                localizedName(AppStrings.of(context), offer.name, offer.nameAr),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: Theme.of(context).textTheme.labelMedium?.copyWith(
                  color: palette.onAccent,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// Rating, kind, arrival time (preparation time where there is none), delivery fee (in a list for an address) and minimum order, on as many lines as they need.
class StoreFacts extends StatelessWidget {
  const StoreFacts({super.key, required this.store, this.showKind = true});

  final PublicStoreDto store;
  final bool showKind;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final theme = Theme.of(context);
    final minimum = store.minimumOrderMinor;
    final fee = store.deliveryFeeMinor;
    // The amount and its currency never break apart.
    String money(String minor) => formatMoney(
      minor,
      exponent: store.currency.exponent.toInt(),
      currency: store.currency.code,
    ).replaceAll(' ', '\u00a0');
    return DefaultTextStyle.merge(
      style: theme.textTheme.bodySmall?.copyWith(
        color: theme.colorScheme.onSurfaceVariant,
      ),
      child: Wrap(
        spacing: WasselSpace.s3,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          if (store.rating case final rating?) RatingLabel(rating: rating),
          if (showKind)
            Text(localizedName(s, store.type.name, store.type.nameAr)),
          Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(
                Icons.schedule_rounded,
                size: 16,
                color: theme.colorScheme.onSurfaceVariant,
              ),
              const SizedBox(width: 4),
              Flexible(
                child: Text(
                  store.arrival == null
                      ? s.prepTime(store.prepTimeMinutes.toInt())
                      : ArrivalStrings.of(context).minutes(
                          store.arrival!.fromMinutes,
                          store.arrival!.toMinutes,
                        ),
                  key: const Key('store-time'),
                ),
              ),
            ],
          ),
          if (fee != null)
            Text(
              isZeroMinor(fee) ? s.freeDelivery : s.deliveryCost(money(fee)),
              key: const Key('store-delivery-fee'),
            ),
          if (minimum != null && !isZeroMinor(minimum))
            Text(s.minimumOrder(money(minimum))),
        ],
      ),
    );
  }
}

/// Whether a store takes orders now, as the server computed it (hours in the store's zone).
class OpenBadge extends StatelessWidget {
  const OpenBadge({super.key, required this.openNow});

  final OpenNowDto openNow;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    return StatusPill(
      tone: openNow.open
          ? Tone.good
          : openNow.reason == OpenNowDtoReason.busy
          ? Tone.waiting
          : Tone.neutral,
      label: switch (openNow.reason) {
        _ when openNow.open => s.storeOpen,
        OpenNowDtoReason.busy => s.storeBusy,
        OpenNowDtoReason.outsideHours => s.storeClosedNow,
        OpenNowDtoReason.temporarilyClosed => s.storeTemporarilyClosed,
        _ => s.storeUnavailableShort,
      },
    );
  }
}
