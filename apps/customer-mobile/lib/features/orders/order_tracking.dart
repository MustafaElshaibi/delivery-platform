import 'dart:async';

import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart' show RealtimeStatus;
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:latlong2/latlong.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/providers.dart';
import '../shop_providers.dart';

/// The delivery statuses in which the server may show a position (policy `delivery.tracking`
/// decides which of them, and everything else).
bool trackingPossible(String? deliveryStatus) =>
    deliveryStatus == 'PICKED_UP' || deliveryStatus == 'EN_ROUTE';

/// The device clock; replaced in tests to age a position.
final trackingClockProvider = Provider<DateTime Function()>(
  (ref) => DateTime.now,
);

/// Where map tiles come from; replaced in tests. Nothing is stored on disk: the tile provider's
/// `cacheTtlSeconds` is only an upper bound, and keeping nothing always satisfies it.
final trackingTileProvider = Provider<TileProvider Function()>(
  (ref) =>
      () => NetworkTileProvider(
        cachingProvider: const DisabledMapCachingProvider(),
        silenceExceptions: true,
      ),
);

/// The tile source, if the platform switched one on. A failure means no map, only the text.
final mapTilesProvider = FutureProvider.autoDispose<MapTilesDto>(
  (ref) => ref.watch(orderRepositoryProvider).mapTiles(),
  retry: noRetry,
);

/// How often the age of a position is redrawn.
const _redraw = Duration(seconds: 5);

/// The slowest the screen asks while the live connection delivers positions.
const _livePoll = Duration(seconds: 30);

/// The shortest interval used before the server has named its own.
const _defaultInterval = Duration(seconds: 10);

class _Fix {
  const _Fix(this.point, this.recordedAt);

  final LatLng point;
  final DateTime recordedAt;
}

/// Where the order is, while it is on the way (T-MOBILE-004, plan §16.3). The server decides
/// whether there is a position at all; this only shows it, ages it (greyed, then hidden) and
/// forgets it when the server says so. It asks again on live events and reconnects, and otherwise
/// no more often than the policy interval, and not at all while the screen is not visible.
class TrackingSection extends ConsumerStatefulWidget {
  const TrackingSection({
    super.key,
    required this.orderId,
    required this.deliveryStatus,
  });

  final String orderId;
  final String deliveryStatus;

  @override
  ConsumerState<TrackingSection> createState() => _TrackingSectionState();
}

class _TrackingSectionState extends ConsumerState<TrackingSection>
    with WidgetsBindingObserver {
  TrackingDto? _view;
  _Fix? _fix;

  /// Server time minus device time, so a wrong device clock does not change a position's age.
  Duration _offset = Duration.zero;
  Timer? _poll;
  Timer? _tick;
  bool _foreground = true;
  bool _onScreen = true;
  int _request = 0;

  bool get _active => _foreground && _onScreen;

  DateTime get _serverNow => ref.read(trackingClockProvider)().add(_offset);

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    final state = WidgetsBinding.instance.lifecycleState;
    _foreground = state == null || state == AppLifecycleState.resumed;
  }

  /// A page covering this one stops its tickers: the screen is then not visible.
  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final onScreen = TickerMode.valuesOf(context).enabled;
    final first = _request == 0;
    if (onScreen != _onScreen || first) {
      _onScreen = onScreen;
      _visibilityChanged();
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    final foreground = state == AppLifecycleState.resumed;
    if (foreground == _foreground) return;
    _foreground = foreground;
    _visibilityChanged();
  }

  @override
  void didUpdateWidget(TrackingSection old) {
    super.didUpdateWidget(old);
    if (old.orderId != widget.orderId) {
      _view = null;
      _fix = null;
    }
    if (_active &&
        (old.orderId != widget.orderId ||
            old.deliveryStatus != widget.deliveryStatus)) {
      unawaited(_load());
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _stop();
    super.dispose();
  }

  void _visibilityChanged() {
    _stop();
    if (!_active) return;
    _tick = Timer.periodic(_redraw, (_) => setState(() {}));
    unawaited(_load());
  }

  void _stop() {
    _poll?.cancel();
    _tick?.cancel();
    _poll = null;
    _tick = null;
  }

  void _schedule() {
    _poll?.cancel();
    if (!_active || _view?.state == TrackingDtoState.ended) return;
    var wait = _view == null
        ? _defaultInterval
        : Duration(seconds: _view!.minIntervalSeconds.toInt());
    final live = ref.read(realtimeProvider)?.isLive ?? false;
    if (live && wait < _livePoll) wait = _livePoll;
    _poll = Timer(wait, () => unawaited(_load()));
  }

  Future<void> _load() async {
    final request = ++_request;
    _poll?.cancel();
    try {
      final view = await ref
          .read(orderRepositoryProvider)
          .tracking(widget.orderId);
      if (!mounted || request != _request) return;
      setState(() {
        _view = view;
        _offset = view.asOf.difference(ref.read(trackingClockProvider)());
        final p = view.position;
        final next = p == null
            ? null
            : _Fix(LatLng(p.lat.toDouble(), p.lng.toDouble()), p.recordedAt);
        // A live event may be newer than this answer; "no position" always wins.
        final held = _fix;
        _fix =
            next != null &&
                held != null &&
                held.recordedAt.isAfter(next.recordedAt)
            ? held
            : next;
      });
    } catch (_) {
      // Keep what is shown: it ages out by itself.
      if (!mounted || request != _request) return;
    }
    _schedule();
  }

  void _onEvent(String event, Map<String, Object?> payload) {
    if (payload['orderId'] != widget.orderId) return;
    if (event == 'order.status_changed' || event == 'delivery.status_changed') {
      // The courier may have changed: show nothing until the server says again.
      setState(() => _fix = null);
      if (_active) unawaited(_load());
      return;
    }
    if (event != 'delivery.location_updated') return;
    final state = _view?.state;
    if (state != TrackingDtoState.onTheWay &&
        state != TrackingDtoState.unavailable) {
      return;
    }
    final lat = payload['lat'];
    final lng = payload['lng'];
    final at = DateTime.tryParse('${payload['recordedAt']}');
    if (lat is! num || lng is! num || at == null) return;
    if (_fix != null && !at.isAfter(_fix!.recordedAt)) return;
    setState(() => _fix = _Fix(LatLng(lat.toDouble(), lng.toDouble()), at));
  }

  @override
  Widget build(BuildContext context) {
    ref.listen(realtimeMessagesProvider, (_, next) {
      final m = next.value;
      if (m != null) _onEvent(m.event, m.payload);
    });
    ref.listen(realtimeStatusProvider, (previous, next) {
      if (next.value == RealtimeStatus.live &&
          previous?.value != RealtimeStatus.live &&
          _active) {
        unawaited(_load());
      }
    });
    // Watched even before there is a position, so the map is ready with the first one.
    final tiles = ref.watch(mapTilesProvider).value;
    final view = _view;
    if (view == null || view.state == TrackingDtoState.ended) {
      return const SizedBox.shrink();
    }
    final s = AppStrings.of(context);
    final theme = Theme.of(context);
    final stale = Duration(seconds: view.staleAfterSeconds.toInt());
    final held = _fix;
    var age = held == null
        ? Duration.zero
        : _serverNow.difference(held.recordedAt);
    if (age.isNegative) age = Duration.zero;
    final fix = held != null && age < stale ? held : null;
    final old = age * 2 >= stale;
    final destination = LatLng(
      view.destination.lat.toDouble(),
      view.destination.lng.toDouble(),
    );
    // Only this line is announced, and it changes only with the state. The distance and age
    // change with every redraw: they can be read, but are not announced by themselves.
    final state = fix != null
        ? (old ? s.trackingLastKnown : s.trackingOnTheWay)
        : view.state == TrackingDtoState.notStarted
        ? s.trackingNotStarted
        : s.trackingUnavailable;
    final details = fix == null
        ? const <String>[]
        : [
            s.trackingDistance(
              const Distance().as(LengthUnit.Meter, fix.point, destination),
            ),
            s.trackingUpdated(age),
          ];
    final style = old && fix != null
        ? TextStyle(color: theme.disabledColor)
        : null;
    final template = tiles?.urlTemplate;
    return Padding(
      padding: const EdgeInsets.only(top: 12),
      child: Column(
        key: const Key('tracking'),
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(s.trackingTitle, style: theme.textTheme.titleMedium),
          const SizedBox(height: 4),
          Semantics(
            key: const Key('tracking-state'),
            container: true,
            liveRegion: true,
            child: Text(state, style: style),
          ),
          for (final line in details) Text(line, style: style),
          if (fix != null && tiles != null && tiles.enabled && template != null)
            _TrackingMap(
              template: template,
              attribution: tiles.attribution ?? '',
              courier: fix.point,
              destination: destination,
              old: old,
            ),
        ],
      ),
    );
  }
}

class _TrackingMap extends ConsumerStatefulWidget {
  const _TrackingMap({
    required this.template,
    required this.attribution,
    required this.courier,
    required this.destination,
    required this.old,
  });

  final String template;
  final String attribution;
  final LatLng courier;
  final LatLng destination;
  final bool old;

  @override
  ConsumerState<_TrackingMap> createState() => _TrackingMapState();
}

class _TrackingMapState extends ConsumerState<_TrackingMap> {
  final _controller = MapController();
  late final TileProvider _tiles = ref.read(trackingTileProvider)();

  CameraFit get _fit => CameraFit.coordinates(
    coordinates: [widget.courier, widget.destination],
    padding: const EdgeInsets.all(40),
    maxZoom: 16,
  );

  @override
  void didUpdateWidget(_TrackingMap old) {
    super.didUpdateWidget(old);
    if (old.courier != widget.courier) _controller.fitCamera(_fit);
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  Marker _marker(Key key, LatLng point, IconData icon, Color color) => Marker(
    point: point,
    width: 36,
    height: 36,
    child: Icon(icon, key: key, size: 32, color: color),
  );

  @override
  Widget build(BuildContext context) {
    final s = AppStrings.of(context);
    final colors = Theme.of(context).colorScheme;
    return Semantics(
      container: true,
      label: s.trackingMapLabel,
      image: true,
      child: ExcludeSemantics(
        child: SizedBox(
          height: 220,
          // Maps are never mirrored: east stays on the right in Arabic too.
          child: Directionality(
            textDirection: TextDirection.ltr,
            child: FlutterMap(
              mapController: _controller,
              options: MapOptions(
                initialCameraFit: _fit,
                // It sits in a scrolling page and follows the courier by itself.
                interactionOptions: const InteractionOptions(
                  flags: InteractiveFlag.none,
                ),
              ),
              children: [
                TileLayer(
                  urlTemplate: widget.template,
                  tileProvider: _tiles,
                  userAgentPackageName: 'com.wassel.customer',
                ),
                MarkerLayer(
                  markers: [
                    _marker(
                      const Key('map-destination'),
                      widget.destination,
                      Icons.home,
                      colors.primary,
                    ),
                    _marker(
                      const Key('map-courier'),
                      widget.courier,
                      Icons.two_wheeler,
                      widget.old ? Colors.grey : colors.tertiary,
                    ),
                  ],
                ),
                Align(
                  alignment: Alignment.bottomRight,
                  child: ColoredBox(
                    color: colors.surface.withValues(alpha: 0.8),
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 4),
                      child: Text(
                        widget.attribution,
                        key: const Key('map-attribution'),
                        style: Theme.of(context).textTheme.labelSmall,
                      ),
                    ),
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
