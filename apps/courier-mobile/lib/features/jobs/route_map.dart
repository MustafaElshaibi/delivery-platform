import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:dp_mobile_core/map.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:latlong2/latlong.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/providers.dart';

/// The platform's tile source, if one is on. A failure means no map; the card works without it.
final mapTilesProvider = FutureProvider.autoDispose<MapTilesDto>((ref) async {
  final api = ref.watch(mobileApiProvider);
  return (await callApi(() => api.api.maps.mapTilesTiles())).data;
}, retry: (_, _) => null);

/// Where map tiles come from; replaced in tests.
final mapTileProvider = Provider<TileProviderFactory>((ref) => networkTiles);

/// A still map of the store and the customer (T-MOBILE-012), to see the way at a glance. It draws
/// no route: directions stay with the phone's own maps app (D-020). Nothing without a tile
/// source, or when it does not cover both places.
class RouteMap extends ConsumerWidget {
  const RouteMap({super.key, required this.pickup, required this.dropoff});

  final LatLng pickup;
  final LatLng dropoff;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final tiles = ref.watch(mapTilesProvider).value;
    if (!hasTiles(tiles) ||
        !insideTiles(tiles!, pickup) ||
        !insideTiles(tiles, dropoff)) {
      return const SizedBox.shrink();
    }
    final light = WasselPalette.of(WasselColors.light);
    return Padding(
      padding: const EdgeInsets.only(bottom: WasselSpace.s3),
      child: Semantics(
        container: true,
        image: true,
        label: AppStrings.of(context).job.routeMapLabel,
        child: ExcludeSemantics(
          child: IgnorePointer(
            child: ClipRRect(
              borderRadius: BorderRadius.circular(WasselRadius.card),
              child: SizedBox(
                height: 180,
                child: TileMap(
                  key: ValueKey((pickup, dropoff)),
                  tiles: tiles,
                  tileProvider: ref.watch(mapTileProvider),
                  packageName: 'com.wassel.courier',
                  initialFit: CameraFit.coordinates(
                    coordinates: [pickup, dropoff],
                    padding: const EdgeInsets.all(40),
                    maxZoom: 16,
                  ),
                  markers: [
                    roundMarker(
                      key: const Key('map-store'),
                      point: pickup,
                      icon: Icons.storefront_rounded,
                      color: light.header,
                    ),
                    roundMarker(
                      key: const Key('map-customer'),
                      point: dropoff,
                      icon: Icons.home_rounded,
                      color: light.deep,
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
