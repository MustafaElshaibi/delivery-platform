import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/formatting.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/l10n/localized.dart';
import '../../core/routing/gate.dart';
import '../reviews/rating_label.dart';
import 'store_type_icon.dart';

/// A store in a list: its kind, whether it takes orders, rating, preparation time and minimum
/// order, all as the server computed them.
class StoreCard extends StatelessWidget {
  const StoreCard({super.key, required this.store});

  final PublicStoreDto store;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final theme = Theme.of(context);
    final minimum = store.minimumOrderMinor;
    final details = [
      s.prepTime(store.prepTimeMinutes.toInt()),
      if (minimum != null && !isZeroMinor(minimum))
        s.minimumOrder(
          formatMoney(
            minimum,
            exponent: store.currency.exponent.toInt(),
            currency: store.currency.code,
          ),
        ),
    ];
    final opens = store.openNow.open ? null : store.opensNext;
    return Card(
      clipBehavior: Clip.antiAlias,
      child: Semantics(
        button: true,
        child: InkWell(
          onTap: () => context.push(Routes.store(store.id)),
          child: Padding(
            padding: const EdgeInsets.all(12),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                StoreTypeTile(iconKey: store.type.icon.toJson()),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        localizedName(s, store.name, store.nameAr),
                        style: theme.textTheme.titleMedium,
                      ),
                      Text(
                        localizedName(s, store.type.name, store.type.nameAr),
                      ),
                      if (store.rating case final rating?)
                        RatingLabel(rating: rating),
                      Text(details.join(' · ')),
                      const SizedBox(height: 4),
                      Wrap(
                        spacing: 8,
                        runSpacing: 4,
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
                            ),
                        ],
                      ),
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

/// Whether a store takes orders now, as the server computed it (hours in the store's zone).
class OpenBadge extends StatelessWidget {
  const OpenBadge({super.key, required this.openNow});

  final OpenNowDto openNow;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final scheme = Theme.of(context).colorScheme;
    final label = switch (openNow.reason) {
      _ when openNow.open => s.storeOpen,
      OpenNowDtoReason.busy => s.storeBusy,
      OpenNowDtoReason.outsideHours => s.storeClosedNow,
      OpenNowDtoReason.temporarilyClosed => s.storeTemporarilyClosed,
      _ => s.storeUnavailableShort,
    };
    return Chip(
      label: Text(label),
      backgroundColor: openNow.open
          ? scheme.primaryContainer
          : scheme.surfaceContainerHighest,
    );
  }
}
