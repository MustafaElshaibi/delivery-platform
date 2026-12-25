import 'dart:async';

import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:latlong2/latlong.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/location/location_source.dart';
import '../../shared/map/base_map.dart';
import '../../shared/widgets/form_parts.dart';
import '../shop_providers.dart';
import 'far_away.dart';

/// Coordinates as shown to the customer. Never logged.
String formatPoint(GeoPoint p) =>
    '${p.lat.toStringAsFixed(5)}, ${p.lng.toStringAsFixed(5)}';

/// Full page where the map moves under a fixed pin. Pops the chosen [GeoPoint] on confirm and
/// nothing otherwise. It needs no location permission. For a delivery address it asks the API
/// whether the point under the pin is served (T-MOBILE-012).
class MapPickerPage extends ConsumerStatefulWidget {
  const MapPickerPage({
    super.key,
    required this.tiles,
    required this.start,
    required this.startIsChoice,
    this.forDelivery = false,
  });

  final MapTilesDto tiles;

  /// Inside the tile area.
  final GeoPoint start;

  /// False when [start] is only somewhere to look from (the middle of the area): confirming
  /// then waits until the customer has moved the map or used their location.
  final bool startIsChoice;

  /// Says when nothing delivers to the pin (and does not take it), or when it is far from the
  /// customer. False for other places, such as a store's.
  final bool forDelivery;

  @override
  ConsumerState<MapPickerPage> createState() => _MapPickerPageState();
}

class _MapPickerPageState extends ConsumerState<MapPickerPage> {
  static const _pinSize = 48.0;

  /// The pin rests this long before the server is asked about it.
  static const _rest = Duration(milliseconds: 400);

  final _controller = MapController();
  late GeoPoint _center = widget.start;
  late bool _chosen = widget.startIsChoice;
  bool _locating = false;
  bool _tilesFailed = false;
  String? _error;

  /// Whether the platform delivers to [_center]; null while unknown. Unknown stops nothing: the
  /// form asks again with the chosen point.
  bool? _covered;
  Timer? _ask;

  @override
  void initState() {
    super.initState();
    if (_chosen) _askCoverage();
  }

  void _askCoverage() {
    _ask?.cancel();
    if (!widget.forDelivery) return;
    _ask = Timer(_rest, () async {
      final point = _center;
      bool? covered;
      try {
        covered = await ref.read(addressRepositoryProvider).covers(point);
      } catch (_) {
        // Offline or refused: the form says so if it stays that way.
      }
      if (mounted && point == _center) setState(() => _covered = covered);
    });
  }

  @override
  void dispose() {
    _ask?.cancel();
    _controller.dispose();
    super.dispose();
  }

  Future<void> _locate() async {
    final s = AppStrings.of(context);
    setState(() {
      _locating = true;
      _error = null;
    });
    try {
      final point = await ref.read(locationSourceProvider).current();
      if (!mounted) return;
      // Moving there would stop at the edge of the map and look like the customer's place.
      if (!insideTileArea(widget.tiles, point)) {
        setState(() => _error = s.mapLocationOutside);
        return;
      }
      _controller.move(LatLng(point.lat, point.lng), pointZoom(widget.tiles));
      setState(() => _chosen = true);
    } on LocationUnavailable catch (e) {
      if (mounted) setState(() => _error = s.locationProblem(e.problem));
    } finally {
      if (mounted) setState(() => _locating = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final theme = Theme.of(context);
    const button = Size.fromHeight(48);
    final outside = _chosen && _covered == false;
    final far =
        widget.forDelivery &&
        _chosen &&
        !outside &&
        isFarAway(ref.watch(hereProvider).value, _center);
    return Scaffold(
      appBar: AppBar(title: Text(s.mapPickerTitle)),
      body: SafeArea(
        child: LayoutBuilder(
          builder: (context, constraints) => Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Expanded(
                child: Semantics(
                  container: true,
                  label: s.mapPickerLabel,
                  child: Stack(
                    fit: StackFit.expand,
                    children: [
                      BaseMap(
                        tiles: widget.tiles,
                        controller: _controller,
                        initialCenter: LatLng(
                          widget.start.lat,
                          widget.start.lng,
                        ),
                        keepInArea: true,
                        interaction: const InteractionOptions(
                          flags: InteractiveFlag.all & ~InteractiveFlag.rotate,
                        ),
                        onMoved: (c, byGesture) => setState(() {
                          final next = GeoPoint(c.latitude, c.longitude);
                          // A zoom that leaves the pin where it was chooses nothing.
                          if (byGesture && next != _center) _chosen = true;
                          if (next == _center) return;
                          _center = next;
                          _covered = null;
                          _askCoverage();
                        }),
                        onTileFailure: () {
                          if (!_tilesFailed) {
                            setState(() => _tilesFailed = true);
                          }
                        },
                      ),
                      // The tip of the pin marks the centre.
                      IgnorePointer(
                        child: Center(
                          child: Transform.translate(
                            offset: const Offset(0, -_pinSize * 5 / 12),
                            child: Icon(
                              Icons.location_pin,
                              key: const Key('picker-pin'),
                              size: _pinSize,
                              color: theme.colorScheme.error,
                            ),
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
              ConstrainedBox(
                constraints: BoxConstraints(
                  maxHeight: constraints.maxHeight * 0.6,
                ),
                child: SingleChildScrollView(
                  padding: const EdgeInsets.all(16),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      ErrorText(_tilesFailed ? s.mapLoadFailed : null),
                      ErrorText(_error),
                      if (outside || far)
                        Padding(
                          padding: const EdgeInsets.only(bottom: 8),
                          child: Semantics(
                            liveRegion: true,
                            child: Notice(
                              key: Key(outside ? 'map-outside' : 'map-far'),
                              message: outside ? s.outsideMovePin : s.farAway,
                              icon: outside
                                  ? Icons.wrong_location_outlined
                                  : Icons.info_outline_rounded,
                              tone: outside ? Tone.bad : Tone.waiting,
                            ),
                          ),
                        ),
                      // Above the button while it says why confirming is not possible;
                      // below it afterwards, so large text does not push the button away.
                      if (!_chosen) ...[
                        Text(s.mapHint),
                        const SizedBox(height: 8),
                      ],
                      FilledButton(
                        key: const Key('map-confirm'),
                        style: FilledButton.styleFrom(minimumSize: button),
                        onPressed: _chosen && !outside
                            ? () => Navigator.of(context).pop(_center)
                            : null,
                        child: Text(s.mapConfirm),
                      ),
                      const SizedBox(height: 8),
                      OutlinedButton.icon(
                        key: const Key('map-my-location'),
                        style: OutlinedButton.styleFrom(minimumSize: button),
                        onPressed: _locating ? null : _locate,
                        icon: const Icon(Icons.my_location),
                        label: Text(s.useMyLocation),
                      ),
                      const SizedBox(height: 8),
                      if (_chosen) Text(s.mapHint),
                      Text(
                        formatPoint(_center),
                        key: const Key('map-center'),
                        textDirection: TextDirection.ltr,
                        textAlign: TextAlign.center,
                        style: theme.textTheme.bodySmall,
                      ),
                    ],
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// A small still map of the chosen point, so that a wrong position is seen before saving.
class PointPreview extends StatelessWidget {
  const PointPreview({super.key, required this.tiles, required this.point});

  final MapTilesDto tiles;
  final GeoPoint point;

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    if (!insideTileArea(tiles, point)) {
      return Text(s.mapPointOutside, key: const Key('preview-outside'));
    }
    final at = LatLng(point.lat, point.lng);
    return Semantics(
      container: true,
      image: true,
      label: s.mapPreviewLabel,
      child: ExcludeSemantics(
        child: IgnorePointer(
          child: SizedBox(
            height: 160,
            child: BaseMap(
              // A new point is a new map: the camera only takes its place when it is made.
              key: ValueKey(point),
              tiles: tiles,
              initialCenter: at,
              markers: [
                Marker(
                  point: at,
                  width: 40,
                  height: 40,
                  alignment: Alignment.topCenter,
                  child: Icon(
                    Icons.location_pin,
                    key: const Key('preview-pin'),
                    size: 40,
                    color: Theme.of(context).colorScheme.error,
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
