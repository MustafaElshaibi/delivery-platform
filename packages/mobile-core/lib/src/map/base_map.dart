import 'dart:async';
import 'dart:math';

import 'package:dp_api_client/dp_api_client.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:latlong2/latlong.dart';
import 'package:material_ui/material_ui.dart';

/// The built-in cache's own default is 1 GB.
const maxTileCacheBytes = 100000000;

Duration? _freshFor;

/// Nothing is stored unless the provider's policy gives a time. With one, flutter_map's built-in
/// cache (app cache directory) treats a tile as fresh for that long, whatever the server's
/// headers say; after that it asks the server again and does not show the old tile if the
/// request fails. The built-in cache is one instance per process, so a changed time replaces it.
MapCachingProvider tileCache(int? cacheTtlSeconds) {
  if (cacheTtlSeconds == null) return const DisabledMapCachingProvider();
  final fresh = Duration(seconds: cacheTtlSeconds);
  if (_freshFor != null && _freshFor != fresh) {
    unawaited(BuiltInMapCachingProvider.getOrCreateInstance().destroy());
  }
  _freshFor = fresh;
  return BuiltInMapCachingProvider.getOrCreateInstance(
    overrideFreshAge: fresh,
    maxCacheSize: maxTileCacheBytes,
  );
}

/// Whether there is a map to show at all.
bool hasTiles(MapTilesDto? tiles) =>
    tiles != null && tiles.enabled && tiles.urlTemplate != null;

/// The image set for the reader's language and theme, where the platform has one per style
/// (`docs/maps.md`): light-ar, light-en, dark-ar or dark-en. Otherwise its one set.
String? tileUrl(MapTilesDto tiles, Locale locale, Brightness brightness) {
  final styled = tiles.styledUrlTemplate;
  if (styled == null) return tiles.urlTemplate;
  final language = locale.languageCode == 'en' ? 'en' : 'ar';
  return styled.replaceAll('{style}', '${brightness.name}-$language');
}

/// The area the tiles cover, when the policy states it.
LatLngBounds? tileArea(MapTilesDto tiles) {
  final b = tiles.bounds;
  return b == null
      ? null
      : LatLngBounds(
          LatLng(b.south.toDouble(), b.west.toDouble()),
          LatLng(b.north.toDouble(), b.east.toDouble()),
        );
}

/// True when the area is not stated: nothing is assumed about it.
bool insideTiles(MapTilesDto tiles, LatLng point) =>
    tileArea(tiles)?.contains(point) ?? true;

/// The zoom a map opened on a single point uses, never below what the source has.
double pointZoom(MapTilesDto tiles) => max(16, tiles.minZoom ?? 0).toDouble();

/// Whose map to ask for (`GET /maps/tiles`): that of a city, or of the city around a place.
typedef MapPlace = ({String? cityId, double? lat, double? lng});

/// The platform's map, while no place is known.
const MapPlace anywhere = (cityId: null, lat: null, lng: null);

MapPlace mapOfCity(String cityId) => (cityId: cityId, lat: null, lng: null);

/// Two decimals (about 1 km) choose the city; the exact place is not sent.
MapPlace mapAround(double lat, double lng) =>
    (cityId: null, lat: _coarse(lat), lng: _coarse(lng));

double _coarse(double degrees) => (degrees * 100).round() / 100;

/// Makes the tile client of a map from the policy's cache time.
typedef TileProviderFactory = TileProvider Function(int? cacheTtlSeconds);

/// flutter_map's own client, never the API client, so no tile request carries the session.
TileProvider networkTiles(int? cacheTtlSeconds) => NetworkTileProvider(
  cachingProvider: tileCache(cacheTtlSeconds),
  silenceExceptions: true,
);

/// The one map of both apps: the policy's tiles with their attribution, never mirrored. Above the
/// source's highest zoom its tiles are scaled up, and nothing outside its area is requested.
class TileMap extends StatefulWidget {
  const TileMap({
    super.key,
    required this.tiles,
    required this.tileProvider,
    required this.packageName,
    this.controller,
    this.initialCenter,
    this.initialFit,
    this.keepInArea = false,
    this.interaction = const InteractionOptions(flags: InteractiveFlag.none),
    this.onMoved,
    this.onReady,
    this.onTileFailure,
    this.markers = const [],
    this.lines = const [],
    this.layers = const [],
    this.routeAttribution,
  });

  /// Must satisfy [hasTiles].
  final MapTilesDto tiles;
  final TileProviderFactory tileProvider;

  /// Tells the tile server which app asks.
  final String packageName;
  final MapController? controller;
  final LatLng? initialCenter;
  final CameraFit? initialFit;

  /// Keep the camera's centre inside [tileArea]; the initial centre must already be inside.
  final bool keepInArea;
  final InteractionOptions interaction;

  /// The map is on the screen; [controller] works from now on.
  final VoidCallback? onReady;

  /// The camera moved; `byGesture` is true only when the user's touch moved it.
  final void Function(LatLng center, bool byGesture)? onMoved;

  /// A tile could not be loaded. May be called more than once.
  final VoidCallback? onTileFailure;
  final List<Marker> markers;

  /// Under the markers, such as a route.
  final List<Polyline> lines;

  /// More layers above the markers.
  final List<Widget> layers;

  /// Whom the route comes from, when it is not in the attribution of the tiles.
  final String? routeAttribution;

  @override
  State<TileMap> createState() => _TileMapState();
}

class _TileMapState extends State<TileMap> {
  /// flutter_map's own default highest zoom.
  static const _defaultMaxZoom = 19;

  // The tile layer disposes it.
  late final TileProvider _provider = widget.tileProvider(
    widget.tiles.cacheTtlSeconds?.toInt(),
  );

  /// The provider answers a failed request silently with a 1x1 transparent image (its errors
  /// would otherwise be printed with the tile address, which tells roughly where the user is).
  Widget _watchTile(BuildContext context, Widget child, TileImage tile) {
    if (tile.imageInfo?.image.width == 1) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) widget.onTileFailure?.call();
      });
    }
    return child;
  }

  @override
  Widget build(BuildContext context) {
    final tiles = widget.tiles;
    final area = tileArea(tiles);
    final minZoom = tiles.minZoom;
    final nativeMax = max(tiles.maxZoom ?? _defaultMaxZoom, minZoom ?? 0);
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final credits = [
      ?tiles.attribution,
      if (widget.routeAttribution case final route?
          when !(tiles.attribution ?? '').contains(route))
        route,
    ];
    // Maps are never mirrored: east stays on the right in Arabic too.
    return Directionality(
      textDirection: TextDirection.ltr,
      child: FlutterMap(
        mapController: widget.controller,
        options: MapOptions(
          // The land colour of the map styles, until a tile is there.
          backgroundColor: theme.brightness == Brightness.dark
              ? const Color(0xFF1F1614)
              : const Color(0xFFF8F3EB),
          initialCenter: widget.initialCenter ?? const LatLng(0, 0),
          initialZoom: pointZoom(tiles),
          initialCameraFit: widget.initialFit,
          minZoom: minZoom?.toDouble(),
          maxZoom: max(_defaultMaxZoom, nativeMax).toDouble(),
          cameraConstraint: widget.keepInArea && area != null
              ? CameraConstraint.containCenter(bounds: area)
              : const CameraConstraint.unconstrained(),
          interactionOptions: widget.interaction,
          onMapReady: widget.onReady,
          onPositionChanged: (camera, byGesture) =>
              widget.onMoved?.call(camera.center, byGesture),
        ),
        children: [
          TileLayer(
            urlTemplate: tileUrl(
              tiles,
              Localizations.localeOf(context),
              theme.brightness,
            ),
            tileProvider: _provider,
            userAgentPackageName: widget.packageName,
            minNativeZoom: minZoom ?? 0,
            maxNativeZoom: nativeMax,
            tileBounds: area,
            tileBuilder: widget.onTileFailure == null ? null : _watchTile,
          ),
          if (widget.lines.isNotEmpty) PolylineLayer(polylines: widget.lines),
          MarkerLayer(markers: widget.markers),
          ...widget.layers,
          Align(
            alignment: Alignment.bottomRight,
            child: ColoredBox(
              color: colors.surface.withValues(alpha: 0.8),
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 4),
                child: Text(
                  credits.join(' · '),
                  key: const Key('map-attribution'),
                  style: Theme.of(context).textTheme.labelSmall,
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}
