import 'dart:async';
import 'dart:math';

import 'package:dp_api_client/dp_api_client.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:latlong2/latlong.dart';
import 'package:material_ui/material_ui.dart';

import 'vector_map.dart';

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
    tiles != null &&
    tiles.enabled &&
    (tiles.urlTemplate != null || tiles.vectorStyleUrl != null);

/// The image set for the reader's language and theme, where the platform has one per style
/// (`docs/maps.md`): light-ar, light-en, dark-ar or dark-en. Otherwise its one set.
String? tileUrl(MapTilesDto tiles, Locale locale, Brightness brightness) {
  final styled = tiles.styledUrlTemplate;
  if (styled == null) return tiles.urlTemplate;
  return _styled(styled, locale, brightness);
}

String _styled(String address, Locale locale, Brightness brightness) {
  final language = locale.languageCode == 'en' ? 'en' : 'ar';
  return address.replaceAll('{style}', '${brightness.name}-$language');
}

/// The area the pictures cover, when the policy states it. A vector map goes further; this is
/// then only where the platform works.
LatLngBounds? tileArea(MapTilesDto tiles) {
  final b = tiles.bounds;
  return b == null
      ? null
      : LatLngBounds(
          LatLng(b.south.toDouble(), b.west.toDouble()),
          LatLng(b.north.toDouble(), b.east.toDouble()),
        );
}

/// Whether the map shows [point]. True for a vector map, and when the area of the pictures is not
/// stated: nothing is assumed about it.
bool insideTiles(MapTilesDto tiles, LatLng point) =>
    hasVectorMap(tiles) || (tileArea(tiles)?.contains(point) ?? true);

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

/// The one map of both apps, with its attribution, never mirrored: the platform's vector map, which
/// goes as far as its file does, else its pictures. Above the highest zoom of the pictures they are
/// scaled up, and nothing outside their area is requested.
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
    this.vectorMap = const VectorMap(),
    this.patience = const Duration(seconds: 10),
  });

  /// Must satisfy [hasTiles].
  final MapTilesDto tiles;
  final TileProviderFactory tileProvider;

  /// Tells the tile server which app asks.
  final String packageName;
  final MapController? controller;
  final LatLng? initialCenter;
  final CameraFit? initialFit;

  /// Keep the camera's centre inside [tileArea], or inside the world with a vector map; the
  /// initial centre must already be inside.
  final bool keepInArea;
  final InteractionOptions interaction;

  /// The map is on the screen; [controller] works from now on.
  final VoidCallback? onReady;

  /// The camera moved; `byGesture` is true only when the user's touch moved it.
  final void Function(LatLng center, bool byGesture)? onMoved;

  /// A part of the map could not be loaded. May be called more than once.
  final VoidCallback? onTileFailure;
  final List<Marker> markers;

  /// Under the markers, such as a route.
  final List<Polyline> lines;

  /// More layers above the markers.
  final List<Widget> layers;

  /// Whom the route comes from, when it is not in the attribution of the tiles.
  final String? routeAttribution;

  final VectorMap vectorMap;

  /// How long the engine of the vector map may take to start before the pictures are shown.
  final Duration patience;

  @override
  State<TileMap> createState() => _TileMapState();
}

class _TileMapState extends State<TileMap> {
  /// flutter_map's own default highest zoom.
  static const _defaultMaxZoom = 19;

  /// Far enough out to see a country; beyond it the world would repeat on the screen.
  static const _vectorMinZoom = 3.0;
  static final _world = LatLngBounds(
    const LatLng(-85, -180),
    const LatLng(85, 180),
  );

  /// The address whose style is [_style] or on its way.
  String? _address;
  String? _style;

  /// The vector map cannot be shown here: the pictures are.
  bool _pictures = false;
  Timer? _watchdog;
  late LatLng? _center = widget.initialCenter;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _loadStyle();
  }

  @override
  void didUpdateWidget(TileMap old) {
    super.didUpdateWidget(old);
    _loadStyle();
  }

  @override
  void dispose() {
    _watchdog?.cancel();
    super.dispose();
  }

  Future<void> _loadStyle() async {
    final template = hasVectorMap(widget.tiles)
        ? widget.tiles.vectorStyleUrl
        : null;
    final address = template == null
        ? null
        : _styled(
            template,
            Localizations.localeOf(context),
            Theme.of(context).brightness,
          );
    if (address == _address) return;
    _address = address;
    _pictures = false;
    // A new language or theme keeps the last map until its own is there.
    if (address == null) _style = null;
    if (address == null) return;
    final style = await widget.vectorMap.style(address);
    if (!mounted || address != _address) return;
    if (style == null) return _showPictures();
    if (_style == null) {
      _watchdog?.cancel();
      _watchdog = Timer(widget.patience, _showPictures);
    }
    setState(() => _style = style);
  }

  /// The engine reports some failures only by staying silent, so [_watchdog] ends here too.
  void _showPictures() {
    _watchdog?.cancel();
    if (!mounted || _pictures) return;
    setState(() {
      _pictures = true;
      _style = null;
    });
    if (_center case final at?) _checkPictures(at);
  }

  /// In place of the vector map, the pictures may have nothing for [at].
  void _checkPictures(LatLng at) {
    if (!_pictures) return;
    if (widget.tiles.urlTemplate == null ||
        !(tileArea(widget.tiles)?.contains(at) ?? true)) {
      _gap();
    }
  }

  void _gap() {
    if (mounted) widget.onTileFailure?.call();
  }

  /// The engine may report while the tree is being built.
  VoidCallback _later(VoidCallback report) =>
      () => WidgetsBinding.instance
        ..addPostFrameCallback((_) => report())
        ..scheduleFrame();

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
    final vector = _address != null;
    // The land colour of the map styles, until the map is there.
    final ground = theme.brightness == Brightness.dark
        ? const Color(0xFF1F1614)
        : const Color(0xFFF8F3EB);
    // Maps are never mirrored: east stays on the right in Arabic too.
    return Directionality(
      textDirection: TextDirection.ltr,
      child: FlutterMap(
        mapController: widget.controller,
        options: MapOptions(
          backgroundColor: ground,
          initialCenter: widget.initialCenter ?? const LatLng(0, 0),
          initialZoom: pointZoom(tiles),
          initialCameraFit: widget.initialFit,
          minZoom: vector ? _vectorMinZoom : minZoom?.toDouble(),
          maxZoom: max(_defaultMaxZoom, nativeMax).toDouble(),
          cameraConstraint: vector
              ? CameraConstraint.containCenter(bounds: _world)
              : widget.keepInArea && area != null
              ? CameraConstraint.containCenter(bounds: area)
              : const CameraConstraint.unconstrained(),
          interactionOptions: widget.interaction,
          onMapReady: widget.onReady,
          onPositionChanged: (camera, byGesture) {
            _center = camera.center;
            _checkPictures(camera.center);
            widget.onMoved?.call(camera.center, byGesture);
          },
        ),
        children: [
          if (_style case final style?)
            widget.vectorMap.layer(
              style: style,
              ground: ground,
              onDrawn: () => _watchdog?.cancel(),
              onBroken: _later(_showPictures),
              onGap: _later(_gap),
            )
          else if ((!vector || _pictures) && tiles.urlTemplate != null)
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
