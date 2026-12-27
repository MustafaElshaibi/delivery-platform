import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/location/location_source.dart';
import '../../shared/map/base_map.dart';
import '../addresses/far_away.dart';
import '../addresses/map_picker.dart';

/// Where the order goes, seen on a map before it is placed (T-MOBILE-012). Without a map source,
/// or for a point it does not cover, the words alone.
class CheckoutAddress extends ConsumerWidget {
  const CheckoutAddress({
    super.key,
    required this.address,
    required this.onChange,
  });

  final AddressDto address;
  final VoidCallback? onChange;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context);
    final theme = Theme.of(context);
    final point = GeoPoint(
      address.location.lat.toDouble(),
      address.location.lng.toDouble(),
    );
    final tiles = ref
        .watch(mapTilesProvider(mapAround(point.lat, point.lng)))
        .value;
    final far = isFarAway(ref.watch(hereProvider).value, point);
    const gap = SizedBox(height: WasselSpace.s3);
    return Panel(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (hasTiles(tiles) && insideTileArea(tiles!, point)) ...[
            ClipRRect(
              borderRadius: BorderRadius.circular(WasselRadius.control),
              child: PointPreview(tiles: tiles, point: point),
            ),
            gap,
          ],
          Row(
            children: [
              Icon(Icons.place_rounded, color: theme.colorScheme.primary),
              const SizedBox(width: WasselSpace.s3),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      '${s.deliverTo}: ${address.label}',
                      style: theme.textTheme.titleSmall,
                    ),
                    Text(
                      address.details,
                      style: theme.textTheme.bodySmall?.copyWith(
                        color: theme.colorScheme.onSurfaceVariant,
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
          if (far) ...[
            gap,
            Notice(key: const Key('checkout-far'), message: s.farAway),
          ],
          Align(
            alignment: AlignmentDirectional.centerEnd,
            child: TextButton(
              key: const Key('checkout-change-address'),
              onPressed: onChange,
              child: Text(s.changeAddress),
            ),
          ),
        ],
      ),
    );
  }
}
