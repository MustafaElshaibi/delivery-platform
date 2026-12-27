import 'dart:async';

import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/design.dart';
import 'package:dp_mobile_core/map.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:latlong2/latlong.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/errors/failure_message.dart';
import '../../core/l10n/app_strings.dart';
import '../../core/location/location_source.dart';
import '../work/duty_controller.dart';
import 'delivery_steps.dart';
import 'external_apps.dart';
import 'job_action_bar.dart';
import 'job_controller.dart';
import 'job_repository.dart';
import 'route_map.dart';

/// The way to the store or the customer on the whole screen (ADR-0053): the road, the next turn,
/// what is left, and the courier moving along it. Leaving the road asks for a new route. Without
/// a route it shows a straight line and says so; the phone's own maps app is always one tap away.
/// It closes by itself when the delivery ends.
class RouteScreen extends ConsumerStatefulWidget {
  const RouteScreen({super.key});

  @override
  ConsumerState<RouteScreen> createState() => _RouteScreenState();
}

class _RouteScreenState extends ConsumerState<RouteScreen> {
  static const _followZoom = 17.0;

  /// Asks again after a failure no sooner than this.
  static const _retry = Duration(seconds: 15);

  final _map = MapController();
  var _watch = OffRouteWatch();

  LatLng? _here;
  RoadRoute? _road;
  RouteProgress? _progress;
  String? _credit;
  bool _mapReady = false;
  bool _follow = true;

  /// A request is under way; the first one, or one after leaving the road.
  bool _asking = false;
  DateTime? _failedAt;

  /// The delivery and place the route is for: another one drops the route.
  (String, bool)? _target;
  int _request = 0;

  @override
  void dispose() {
    _map.dispose();
    super.dispose();
  }

  void _moved(LocationFix fix) {
    final delivery = ref.read(jobProvider).value?.delivery;
    if (delivery == null) return;
    final here = LatLng(fix.lat, fix.lng);
    setState(() {
      _here = here;
      _progress = _road?.progress(here, previous: _progress);
    });
    final progress = _progress;
    final now = DateTime.now();
    if (progress == null) {
      final failed = _failedAt;
      if (failed == null || now.difference(failed) > _retry) {
        unawaited(_ask(delivery));
      }
    } else if (_watch.leftRoute(progress.offBy, now)) {
      unawaited(_ask(delivery));
    }
    if (_follow && _mapReady) _map.move(here, _map.camera.zoom);
  }

  Future<void> _ask(ActiveDelivery delivery) async {
    final here = _here;
    if (here == null || _asking) return;
    final request = ++_request;
    setState(() => _asking = true);
    CourierRouteDtoRoute? answer;
    try {
      answer = await ref
          .read(jobRepositoryProvider)
          .route(delivery.deliveryId, lat: here.latitude, lng: here.longitude);
    } catch (_) {
      // The straight line and the maps app remain.
    }
    if (!mounted || request != _request) return;
    final points = answer == null
        ? const <LatLng>[]
        : decodePolyline(answer.polyline);
    setState(() {
      _asking = false;
      if (answer == null || points.length < 2) {
        _failedAt = DateTime.now();
        return;
      }
      _failedAt = null;
      final seconds = answer.durationSeconds;
      _credit = answer.attribution;
      _road = RoadRoute(
        points: points,
        meters: answer.distanceMeters.toDouble(),
        duration: seconds == null ? null : Duration(seconds: seconds.toInt()),
        steps: [
          for (final s in answer.steps)
            RoadStep(
              maneuver: s.maneuver,
              modifier: s.modifier,
              street: s.street,
              at: LatLng(s.at.lat.toDouble(), s.at.lng.toDouble()),
            ),
        ],
      );
      _progress = _road!.progress(_here!);
    });
  }

  /// The courier picked the order up, or has another delivery: the old road means nothing now.
  void _retarget((String, bool) target) {
    if (_target == target) return;
    _target = target;
    _request++;
    _asking = false;
    _failedAt = null;
    _road = null;
    _progress = null;
    _watch = OffRouteWatch();
  }

  void _toggleFollow(LatLng goal) {
    final here = _here;
    if (here == null) return;
    setState(() => _follow = !_follow);
    if (_follow) {
      _map.move(here, _followZoom);
    } else {
      _map.fitCamera(
        CameraFit.coordinates(
          coordinates: [here, goal, ...?_progress?.lineAhead],
          padding: const EdgeInsets.fromLTRB(48, 160, 48, 64),
          maxZoom: _followZoom,
        ),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    ref.listen(routePositionsProvider, (_, next) {
      if (next.value case final fix?) _moved(fix);
    });
    final job = ref.watch(jobProvider).value;
    final delivery = job?.delivery;
    if (job != null && delivery == null) {
      // Delivered, given back or taken away: the work screen says which.
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (context.mounted && (ModalRoute.of(context)?.isCurrent ?? false)) {
          Navigator.of(context).pop();
        }
      });
    }
    // The store and the customer are in one city.
    final store = delivery?.pickup;
    final tiles = store == null
        ? null
        : ref
              .watch(
                mapTilesProvider(
                  mapAround(store.lat.toDouble(), store.lng.toDouble()),
                ),
              )
              .value;
    if (delivery == null || !hasTiles(tiles)) {
      return Scaffold(appBar: AppBar(), body: const SizedBox.shrink());
    }
    final s = AppStrings.of(context).job;
    final toStore = DeliveryStep.of(delivery.status.toJson(), s).beforePickup;
    _retarget((delivery.deliveryId, toStore));
    final stop = toStore ? delivery.pickup : delivery.dropoff;
    final goal = LatLng(stop.lat.toDouble(), stop.lng.toDouble());
    final here = _here;
    final progress = _progress;
    // Off the road the courier is shown where they are; on it, on the road itself.
    final onRoad = progress != null && progress.offBy < 25;
    return Scaffold(
      body: Column(
        children: [
          Expanded(
            child: Stack(
              children: [
                Semantics(
                  container: true,
                  label: s.routeTitle,
                  child: TileMap(
                    tiles: tiles!,
                    tileProvider: ref.watch(mapTileProvider),
                    packageName: 'com.wassel.courier',
                    controller: _map,
                    initialCenter: here ?? goal,
                    interaction: const InteractionOptions(
                      flags: InteractiveFlag.all & ~InteractiveFlag.rotate,
                    ),
                    onReady: () {
                      _mapReady = true;
                      if (_here case final at?) _map.move(at, _followZoom);
                    },
                    onMoved: (_, byGesture) {
                      if (byGesture && _follow) {
                        setState(() => _follow = false);
                      }
                    },
                    lines: progress != null
                        ? routeLines(context, progress.lineAhead)
                        : here != null && !_asking
                        ? routeLines(context, [here, goal], straight: true)
                        : const [],
                    routeAttribution: progress == null ? null : _credit,
                    markers: [toStore ? storePin(goal) : customerPin(goal)],
                    layers: [
                      if (here != null)
                        GlidingPoint(
                          point: onRoad ? progress.point : here,
                          builder: (_, at) => MarkerLayer(
                            markers: [
                              pinMarker(
                                key: const Key('map-me'),
                                point: at,
                                shape: PinShape.courier,
                                icon: vehicleIcon(
                                  ref
                                      .watch(dutyProvider)
                                      .value
                                      ?.courier
                                      .vehicleType
                                      .toJson(),
                                ),
                                tone: PinTone.courier,
                              ),
                            ],
                          ),
                        ),
                    ],
                  ),
                ),
                SafeArea(
                  bottom: false,
                  // Scrolls when large text needs more than the map's height.
                  child: SingleChildScrollView(
                    padding: const EdgeInsets.all(WasselSpace.s3),
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        MapButton(
                          key: const Key('route-close'),
                          icon: Icons.close_rounded,
                          label: MaterialLocalizations.of(context)
                              .closeButtonTooltip,
                          onPressed: () => Navigator.of(context).pop(),
                        ),
                        const SizedBox(width: WasselSpace.s2),
                        Expanded(
                          child: _NextTurn(
                            progress: progress,
                            state: here == null
                                ? s.routeWaiting
                                : _asking && progress != null
                                ? s.routeRerouting
                                : progress == null && !_asking
                                ? s.routeNone
                                : null,
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
                PositionedDirectional(
                  end: WasselSpace.s3,
                  bottom: WasselSpace.s6,
                  child: MapButton(
                    key: const Key('route-follow'),
                    icon: _follow
                        ? Icons.zoom_out_map_rounded
                        : Icons.my_location_rounded,
                    label: _follow ? s.routeOverview : s.routeFollow,
                    onPressed: here == null ? null : () => _toggleFollow(goal),
                  ),
                ),
              ],
            ),
          ),
          _Destination(
            delivery: delivery,
            toStore: toStore,
            progress: progress,
            problem: job!.problem,
          ),
        ],
      ),
      bottomNavigationBar: const JobActionBar(),
    );
  }
}

IconData _turnIcon(RoadStep step) => switch ((step.maneuver, step.modifier)) {
  ('arrive', _) => Icons.flag_rounded,
  ('roundabout' || 'rotary' || 'roundabout turn', _) =>
    Icons.roundabout_right_rounded,
  (_, 'right') => Icons.turn_right_rounded,
  (_, 'left') => Icons.turn_left_rounded,
  (_, 'slight right') => Icons.turn_slight_right_rounded,
  (_, 'slight left') => Icons.turn_slight_left_rounded,
  (_, 'sharp right') => Icons.turn_sharp_right_rounded,
  (_, 'sharp left') => Icons.turn_sharp_left_rounded,
  (_, 'uturn') => Icons.u_turn_left_rounded,
  _ => Icons.straight_rounded,
};

/// The next thing to do, large; or [state] when there is something else to say. A screen reader
/// hears a new turn, not every change of the distance.
class _NextTurn extends StatelessWidget {
  const _NextTurn({required this.progress, required this.state});

  final RouteProgress? progress;
  final String? state;

  @override
  Widget build(BuildContext context) {
    final step = progress?.nextStep;
    final text = state;
    if (text == null && step == null) return const SizedBox.shrink();
    final s = AppStrings.of(context).job;
    final theme = Theme.of(context);
    final palette = context.palette;
    final color = palette.onDeep;
    return Material(
      key: const Key('route-banner'),
      color: palette.deep,
      elevation: 4,
      borderRadius: BorderRadius.circular(WasselRadius.card),
      child: Padding(
        padding: const EdgeInsets.all(WasselSpace.s3),
        child: text != null
            ? Semantics(
                liveRegion: true,
                child: Text(
                  text,
                  style: theme.textTheme.bodyLarge?.copyWith(color: color),
                ),
              )
            : Row(
                children: [
                  Icon(_turnIcon(step!), size: 40, color: color),
                  const SizedBox(width: WasselSpace.s3),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        if (progress!.metersToNextStep! >= 15)
                          Text(
                            s.inDistance(progress!.metersToNextStep!),
                            style: theme.textTheme.titleMedium?.copyWith(
                              color: color,
                            ),
                          ),
                        Semantics(
                          liveRegion: true,
                          child: Text(
                            s.turn(step.maneuver, step.modifier, step.street),
                            key: const Key('route-turn'),
                            maxLines: 3,
                            overflow: TextOverflow.ellipsis,
                            style: theme.textTheme.titleLarge?.copyWith(
                              color: color,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
      ),
    );
  }
}

/// Where the way ends, how long it still takes, and the other ways to get there.
class _Destination extends ConsumerWidget {
  const _Destination({
    required this.delivery,
    required this.toStore,
    required this.progress,
    required this.problem,
  });

  final ActiveDelivery delivery;
  final bool toStore;
  final RouteProgress? progress;

  /// Why the last step was refused; the work screen under this one cannot be seen.
  final Object? problem;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = AppStrings.of(context);
    final theme = Theme.of(context);
    final muted = theme.textTheme.bodySmall?.copyWith(
      color: theme.colorScheme.onSurfaceVariant,
    );
    final customer = delivery.customer;
    final stop = toStore ? delivery.pickup : delivery.dropoff;
    final way = progress;
    final time = way?.remaining;

    Future<void> open(Uri uri) async {
      final messenger = ScaffoldMessenger.of(context);
      final ok = await ref.read(externalLauncherProvider)(uri);
      if (!ok) {
        messenger.showSnackBar(SnackBar(content: Text(s.job.cannotOpen)));
      }
    }

    return Material(
      key: const Key('route-sheet'),
      color: theme.colorScheme.surface,
      elevation: 8,
      borderRadius: const BorderRadius.vertical(
        top: Radius.circular(WasselRadius.sheet),
      ),
      // With large text the sheet scrolls, so the map keeps half the screen.
      child: ConstrainedBox(
        constraints: BoxConstraints(
          maxHeight: MediaQuery.sizeOf(context).height * 0.4,
        ),
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(WasselSpace.s4),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (problem case final error?) ...[
                Notice(
                  key: const Key('route-problem'),
                  message: failureMessage(error, s),
                  icon: Icons.error_outline_rounded,
                  tone: Tone.bad,
                ),
                const SizedBox(height: WasselSpace.s2),
              ],
              if (way != null) ...[
                Text(
                  [
                    if (time != null) s.job.minutes(time),
                    s.job.distance(way.remainingMeters),
                  ].join(' · '),
                  key: const Key('route-eta'),
                  style: theme.textTheme.headlineSmall,
                ),
                if (time != null) Text(s.job.routeEstimate, style: muted),
                const SizedBox(height: WasselSpace.s2),
              ],
              Text(
                toStore ? s.job.routeToStore : s.job.routeToCustomer,
                style: muted,
              ),
              Text(
                toStore
                    ? delivery.storeName
                    : customer.name ?? s.job.customerNoName,
                style: theme.textTheme.titleMedium,
              ),
              if (!toStore) ...[
                Text(customer.addressDetails),
                if (customer.courierNotes case final notes?)
                  Text('${s.job.notesForCourier}: $notes'),
              ],
              const SizedBox(height: WasselSpace.s3),
              Wrap(
                spacing: WasselSpace.s2,
                runSpacing: WasselSpace.s2,
                children: [
                  OutlinedButton.icon(
                    key: const Key('route-external'),
                    onPressed: () => open(
                      mapsUri(
                        stop.lat.toDouble(),
                        stop.lng.toDouble(),
                        label: toStore ? delivery.storeName : null,
                      ),
                    ),
                    icon: const Icon(Icons.navigation_outlined),
                    label: Text(s.job.routeExternal),
                  ),
                  if (!toStore)
                    OutlinedButton.icon(
                      key: const Key('route-call'),
                      onPressed: () => open(dialUri(customer.phone)),
                      icon: const Icon(Icons.call_outlined),
                      label: Text(s.job.call),
                    ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}
