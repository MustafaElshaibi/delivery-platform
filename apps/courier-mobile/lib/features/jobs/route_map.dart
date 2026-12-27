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
import 'route_screen.dart';

/// The map of a place, if one is on. A failure means no map; the card works without it.
final mapTilesProvider = FutureProvider.autoDispose
    .family<MapTilesDto, MapPlace>((ref, place) async {
      final api = ref.watch(mobileApiProvider);
      return (await callApi(
        () => api.api.maps.mapTilesTiles(
          cityId: place.cityId,
          lat: place.lat,
          lng: place.lng,
        ),
      )).data;
    }, retry: (_, _) => null);

/// Where map tiles come from; replaced in tests.
final mapTileProvider = Provider<TileProviderFactory>((ref) => networkTiles);

/// A still map of the store and the customer (T-MOBILE-012), to see the way at a glance; the
/// button on it opens the route screen. Nothing without a tile source, or when it does not cover
/// both places.
class RouteMap extends ConsumerWidget {
  const RouteMap({super.key, required this.pickup, required this.dropoff});

  final LatLng pickup;
  final LatLng dropoff;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final tiles = ref
        .watch(mapTilesProvider(mapAround(pickup.latitude, pickup.longitude)))
        .value;
    if (!hasTiles(tiles) ||
        !insideTiles(tiles!, pickup) ||
        !insideTiles(tiles, dropoff)) {
      return const SizedBox.shrink();
    }
    final s = AppStrings.of(context).job;
    return Padding(
      padding: const EdgeInsets.only(bottom: WasselSpace.s3),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Semantics(
            container: true,
            image: true,
            label: s.routeMapLabel,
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
                      markers: [storePin(pickup), customerPin(dropoff)],
                    ),
                  ),
                ),
              ),
            ),
          ),
          const SizedBox(height: WasselSpace.s2),
          FilledButton.icon(
            key: const Key('open-route'),
            // Over the bottom bar: the way needs the whole screen.
            onPressed: () => Navigator.of(context, rootNavigator: true).push(
              MaterialPageRoute<void>(builder: (_) => const RouteScreen()),
            ),
            icon: const Icon(Icons.route_rounded),
            label: Text(s.openRoute),
          ),
        ],
      ),
    );
  }
}

Marker storePin(LatLng at) => pinMarker(
  key: const Key('map-store'),
  point: at,
  shape: PinShape.store,
  icon: MapIcon.shop,
  tone: PinTone.store,
);

Marker customerPin(LatLng at) => pinMarker(
  key: const Key('map-customer'),
  point: at,
  shape: PinShape.customer,
  icon: MapIcon.home,
  tone: PinTone.customer,
);
