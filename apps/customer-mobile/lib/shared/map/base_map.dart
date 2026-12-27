import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/map.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:latlong2/latlong.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/location/location_source.dart';
import '../../features/shop_providers.dart';

export 'package:dp_mobile_core/map.dart'
    show
        hasTiles,
        anywhere,
        mapAround,
        mapOfCity,
        MapPlace,
        maxTileCacheBytes,
        networkTiles,
        pointZoom,
        MapButton,
        MapIcon,
        MapPin,
        PinShape,
        PinTone,
        RoadRoute,
        GlidingPoint,
        decodePolyline,
        pinMarker,
        routeLines,
        tileArea,
        tileCache,
        vehicleIcon;

/// The map of a place, if one is switched on. A failure means no map, only the text.
final mapTilesProvider = FutureProvider.autoDispose
    .family<MapTilesDto, MapPlace>(
      (ref, place) => ref.watch(orderRepositoryProvider).mapTiles(place),
      retry: noRetry,
    );

/// Where map tiles come from; replaced in tests.
final mapTileProvider = Provider<TileProviderFactory>((ref) => networkTiles);

/// True when the area is not stated: nothing is assumed about it.
bool insideTileArea(MapTilesDto tiles, GeoPoint point) =>
    insideTiles(tiles, LatLng(point.lat, point.lng));

/// [TileMap] with this app's tile client.
class BaseMap extends ConsumerWidget {
  const BaseMap({
    super.key,
    required this.tiles,
    this.controller,
    this.initialCenter,
    this.initialFit,
    this.keepInArea = false,
    this.interaction = const InteractionOptions(flags: InteractiveFlag.none),
    this.onMoved,
    this.onTileFailure,
    this.markers = const [],
    this.lines = const [],
    this.layers = const [],
    this.routeAttribution,
  });

  final MapTilesDto tiles;
  final MapController? controller;
  final LatLng? initialCenter;
  final CameraFit? initialFit;
  final bool keepInArea;
  final InteractionOptions interaction;
  final void Function(LatLng center, bool byGesture)? onMoved;
  final VoidCallback? onTileFailure;
  final List<Marker> markers;
  final List<Polyline> lines;
  final List<Widget> layers;
  final String? routeAttribution;

  @override
  Widget build(BuildContext context, WidgetRef ref) => TileMap(
    tiles: tiles,
    tileProvider: ref.watch(mapTileProvider),
    packageName: 'com.wassel.customer',
    controller: controller,
    initialCenter: initialCenter,
    initialFit: initialFit,
    keepInArea: keepInArea,
    interaction: interaction,
    onMoved: onMoved,
    onTileFailure: onTileFailure,
    markers: markers,
    lines: lines,
    layers: layers,
    routeAttribution: routeAttribution,
  );
}
