import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/formatting.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/l10n/localized.dart';
import '../../core/routing/gate.dart';
import '../reviews/rating_label.dart';
import 'store_pictures.dart';

/// A store in a list: whether it takes orders, rating, preparation time and minimum order, all
/// as the server computed them. A list that already says the kind or that its stores are open
/// leaves that out of the card.
class StoreCard extends StatelessWidget {
  const StoreCard({
    super.key,
    required this.store,
    this.showKind = true,
    this.showOpen = true,
    this.onOpen,
  });

  final PublicStoreDto store;
  final bool showKind;

  /// False where the list is of open stores. A closed store always says so.
  final bool showOpen;

  /// Told when the customer opens the store from this card.
  final VoidCallback? onOpen;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final theme = Theme.of(context);
    final minimum = store.minimumOrderMinor;
    final details = [
      s.prepTime(store.prepTimeMinutes.toInt()),
      if (minimum != null && !isZeroMinor(minimum))
        s.minimumOrder(
          // The amount and its currency never break apart.
          formatMoney(
            minimum,
            exponent: store.currency.exponent.toInt(),
            currency: store.currency.code,
          ).replaceAll(' ', '\u00a0'),
        ),
    ];
    final opens = store.openNow.open ? null : store.opensNext;
    final facts = [
      if (showOpen || !store.openNow.open) OpenLabel(openNow: store.openNow),
      if (opens != null)
        Text(
          s.opensAt(
            inDays: opens.inDays.toInt(),
            dayOfWeek: opens.dayOfWeek.toInt(),
            time: opens.time,
          ),
        ),
      if (showKind) Text(localizedName(s, store.type.name, store.type.nameAr)),
      if (store.rating case final rating?) RatingLabel(rating: rating),
    ];
    return Card(
      clipBehavior: Clip.antiAlias,
      child: Semantics(
        button: true,
        child: InkWell(
          onTap: () {
            onOpen?.call();
            context.push(Routes.store(store.id));
          },
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                StoreLogo(
                  url: store.logoUrl,
                  iconKey: store.type.icon.toJson(),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        localizedName(s, store.name, store.nameAr),
                        style: theme.textTheme.titleMedium,
                      ),
                      if (facts.isNotEmpty)
                        Wrap(
                          spacing: 8,
                          runSpacing: 2,
                          crossAxisAlignment: WrapCrossAlignment.center,
                          children: facts,
                        ),
                      Text(details.join(' · ')),
                    ],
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

String _openLabel(AppStrings s, OpenNowDto openNow) => switch (openNow.reason) {
  _ when openNow.open => s.storeOpen,
  OpenNowDtoReason.busy => s.storeBusy,
  OpenNowDtoReason.outsideHours => s.storeClosedNow,
  OpenNowDtoReason.temporarilyClosed => s.storeTemporarilyClosed,
  _ => s.storeUnavailableShort,
};

Color _openColor(BuildContext context, bool open) {
  final scheme = Theme.of(context).colorScheme;
  return open ? scheme.primaryContainer : scheme.surfaceContainerHighest;
}

/// The small form of [OpenBadge], for a line of a card.
class OpenLabel extends StatelessWidget {
  const OpenLabel({super.key, required this.openNow});

  final OpenNowDto openNow;

  @override
  Widget build(BuildContext context) => DecoratedBox(
    decoration: BoxDecoration(
      color: _openColor(context, openNow.open),
      borderRadius: BorderRadius.circular(6),
    ),
    child: Padding(
      padding: const EdgeInsets.symmetric(horizontal: 6),
      child: Text(
        _openLabel(AppStrings.of(context), openNow),
        style: Theme.of(context).textTheme.labelMedium,
      ),
    ),
  );
}

/// Whether a store takes orders now, as the server computed it (hours in the store's zone).
class OpenBadge extends StatelessWidget {
  const OpenBadge({super.key, required this.openNow});

  final OpenNowDto openNow;

  @override
  Widget build(BuildContext context) => Chip(
    label: Text(_openLabel(AppStrings.of(context), openNow)),
    backgroundColor: _openColor(context, openNow.open),
  );
}
