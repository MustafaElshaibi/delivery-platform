import 'dart:async';

import 'package:dp_api_client/dp_api_client.dart';
import 'package:dp_mobile_core/dp_mobile_core.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/l10n/app_strings.dart';
import '../../core/location/duty_keep_alive.dart';
import '../../core/location/location_source.dart';
import '../jobs/offer_alerts.dart';
import '../../core/providers.dart';
import 'courier_repository.dart';

final courierRepositoryProvider = Provider(
  (ref) => CourierRepository(ref.watch(mobileApiProvider)),
);

/// Debug builds only: use [DevelopmentLocationSource] instead of the GPS (a switch on the work
/// screen, shown only in debug builds).
class UseDevelopmentLocation extends Notifier<bool> {
  @override
  bool build() => false;

  void set(bool value) => state = kDebugMode && value;
}

final useDevelopmentLocationProvider =
    NotifierProvider<UseDevelopmentLocation, bool>(UseDevelopmentLocation.new);

final locationSourceProvider = Provider<LocationSource>(
  (ref) => ref.watch(useDevelopmentLocationProvider)
      ? const DevelopmentLocationSource()
      : DeviceLocationSource(keepAlive: ref.watch(dutyKeepAliveProvider)),
);

/// The courier's positions while the route screen is open; replaced in tests.
final routePositionsProvider = StreamProvider.autoDispose<LocationFix>(
  (ref) => ref.watch(useDevelopmentLocationProvider)
      ? Stream.fromFuture(const DevelopmentLocationSource().current())
      : followDevice(),
);

/// Text for things the app shows outside its screens (the on-duty notification, offer alerts),
/// in the device's language like the app itself: English on English devices, else Arabic.
final deviceStringsProvider = Provider<AppStrings>(
  (ref) => AppStrings.forLocale(PlatformDispatcher.instance.locale),
);

/// How often a position is sent while online. Dispatch ignores positions older than 2 minutes
/// (D-008), so 15 s leaves room for a few failed sends.
final reportIntervalProvider = Provider<Duration>(
  (ref) => const Duration(seconds: 15),
);

/// What the work screen shows.
@immutable
class DutyState {
  const DutyState({
    required this.courier,
    this.busy = false,
    this.lastSentAt,
    this.reportFailing = false,
    this.problem,
    this.notificationsAllowed = true,
  });

  final CourierDto courier;

  /// A go-online or go-offline request is in flight.
  final bool busy;

  /// When the server last accepted a position in this run.
  final DateTime? lastSentAt;

  /// The last periodic send failed (offline, flagged); the next tick tries again.
  final bool reportFailing;

  /// Why the last action failed: a [LocationUnavailable] or an [ApiFailure]; shown once.
  final Object? problem;

  /// False when the courier refused notifications: offers then make no sound in the background.
  final bool notificationsAllowed;

  bool get online => courier.availability == CourierDtoAvailability.available;

  DutyState copyWith({
    CourierDto? courier,
    bool? busy,
    DateTime? lastSentAt,
    bool? reportFailing,
    Object? problem,
    bool clearProblem = false,
    bool? notificationsAllowed,
  }) => DutyState(
    courier: courier ?? this.courier,
    busy: busy ?? this.busy,
    lastSentAt: lastSentAt ?? this.lastSentAt,
    reportFailing: reportFailing ?? this.reportFailing,
    problem: clearProblem ? null : (problem ?? this.problem),
    notificationsAllowed: notificationsAllowed ?? this.notificationsAllowed,
  );
}

/// The courier's duty: availability and position sharing.
///
/// - **Going online** asks for notification permission (offer alerts), gets a location fix
///   (permission, GPS), then sets AVAILABLE and sends that fix at once. Without a location the
///   courier stays offline: being online but invisible to dispatch would be worse than an honest
///   refusal.
/// - **While online** a position goes every [reportIntervalProvider], also in the background while
///   the [DutyKeepAlive] runs (T-MOBILE-007: on Android a foreground service with an ongoing
///   "on duty" notification). It starts when the courier goes online or opens the app while
///   online, and stops when the courier goes offline, signs out or the server says off duty. If it
///   could not start, sharing stops in the background as before.
/// - **On resume** the profile is fetched again (Operations may have changed it, plan §19.4) and
///   sharing restarts if still AVAILABLE.
/// - `COURIER_NOT_ON_DUTY` on a send means the server no longer sees the courier as online:
///   the profile is reloaded and the timer stops.
class DutyController extends AsyncNotifier<DutyState> {
  Timer? _timer;
  bool _foreground = true;
  bool _sending = false;

  /// Moves on whenever the build in use ends: rebuild, invalidation or disposal. Work that
  /// began before an await compares it and stops. (`ref.mounted` cannot say so here: after a
  /// rebuild `ref` is the new one.)
  int _generation = 0;

  /// Moves on when going online or offline starts and when going offline ends: a report or a
  /// reload that was under way then holds an older picture, and must not write it back.
  int _revision = 0;

  /// What the courier must still be told by the build that replaced the one that asked.
  ({String courierId, Object? problem, bool notificationsAllowed})? _carried;

  /// The last position the server accepted, and from whom. A refresh builds the state again, and
  /// must not say that nothing was sent.
  ({String courierId, DateTime at})? _lastSent;

  CourierRepository get _repo => ref.read(courierRepositoryProvider);
  DutyKeepAlive get _keepAlive => ref.read(dutyKeepAliveProvider);

  @override
  Future<DutyState> build() async {
    final session = ref.watch(sessionStateProvider).value;
    final keepAlive = _keepAlive;
    ref.onDispose(() {
      _generation++;
      _stopTimer();
      // A rebuild has a new ref by now; a controller that is gone leaves no service running.
      scheduleMicrotask(() {
        if (!ref.mounted) unawaited(keepAlive.stop());
      });
    });
    if (session is! SignedIn) {
      _stopTimer();
      unawaited(keepAlive.stop());
      throw const SessionEnded();
    }
    final generation = _generation;
    final courier = await _repo.me();
    final carried = _carried;
    final sent = _lastSent;
    final lastSentAt = sent?.courierId == courier.userId ? sent?.at : null;
    final next = carried == null || carried.courierId != courier.userId
        ? DutyState(courier: courier, lastSentAt: lastSentAt)
        : DutyState(
            courier: courier,
            lastSentAt: lastSentAt,
            problem: carried.problem,
            notificationsAllowed: carried.notificationsAllowed,
          );
    if (generation != _generation) return next;
    _carried = null;
    _sync(next);
    // On duty when the app opens or refreshes: send now, not at the first tick. It waits for
    // this build to end, as a report reads the state.
    if (next.online) {
      Timer.run(() {
        if (generation == _generation && _timer != null) unawaited(_tick());
      });
    }
    return next;
  }

  /// The server may have changed under a build that is over: have the current one read it
  /// again, and tell it what to show.
  void _reread(
    String courierId, {
    Object? problem,
    bool notificationsAllowed = true,
  }) {
    if (!ref.mounted) return; // gone: nobody to show it to
    if (problem != null || !notificationsAllowed) {
      _carried = (
        courierId: courierId,
        problem: problem,
        notificationsAllowed: notificationsAllowed,
      );
    }
    ref.invalidateSelf();
  }

  /// Whether the periodic sender runs right now (for tests and the UI).
  bool get sharing => _timer != null;

  Future<void> goOnline() async {
    final current = state.value;
    if (current == null || current.busy) return;
    state = AsyncData(current.copyWith(busy: true, clearProblem: true));
    final generation = _generation;
    final courierId = current.courier.userId;
    final revision = ++_revision;
    var allowed = true;
    try {
      allowed = await ref
          .read(offerAlertsProvider)
          .requestPermission()
          .catchError((Object _) => false);
      // Nothing was sent yet: the new build shows the courier offline, to try again.
      if (generation != _generation) return;
      final fix = await ref.read(locationSourceProvider).current();
      if (generation != _generation) return;
      final courier = await _repo.setAvailable(true);
      if (generation != _generation) {
        return _reread(courierId, notificationsAllowed: allowed);
      }
      var next = current.copyWith(
        courier: courier,
        busy: false,
        clearProblem: true,
        notificationsAllowed: allowed,
      );
      state = AsyncData(next);
      next = await _send(next, fix);
      if (generation != _generation) {
        return _reread(
          courierId,
          problem: next.problem,
          notificationsAllowed: allowed,
        );
      }
      // Gone offline again while the first position was on its way.
      if (revision != _revision) return;
      state = AsyncData(next);
      _sync(next);
    } catch (error) {
      final failure = error is LocationUnavailable
          ? error
          : toApiFailure(error);
      if (generation != _generation) {
        return _reread(
          courierId,
          problem: failure,
          notificationsAllowed: allowed,
        );
      }
      state = AsyncData(current.copyWith(busy: false, problem: failure));
    }
  }

  Future<void> goOffline() async {
    final current = state.value;
    if (current == null || current.busy) return;
    _stopTimer();
    state = AsyncData(current.copyWith(busy: true, clearProblem: true));
    final generation = _generation;
    final courierId = current.courier.userId;
    _revision++;
    final keepAlive = _keepAlive;
    try {
      final courier = await _repo.setAvailable(false);
      // Off duty on the server: the service stops even if this build is over.
      await keepAlive.stop();
      if (generation != _generation) return _reread(courierId);
      _revision++;
      state = AsyncData(
        DutyState(courier: courier, lastSentAt: current.lastSentAt),
      );
    } catch (error) {
      final failure = toApiFailure(error);
      if (generation != _generation) {
        return _reread(courierId, problem: failure);
      }
      final next = current.copyWith(busy: false, problem: failure);
      state = AsyncData(next);
      _sync(next); // still online on the server: keep sharing
    }
  }

  /// Pull to refresh: the profile again from the server.
  Future<void> reload() async {
    ref.invalidateSelf();
    await future;
  }

  /// Best effort: go offline, then sign out, so dispatch stops offering at once.
  Future<void> signOut() async {
    _stopTimer();
    // Read before any await: signing out completes even if this controller goes meanwhile.
    final online = state.value?.online ?? false;
    final repo = _repo;
    final session = ref.read(mobileApiProvider).session;
    await _keepAlive.stop();
    if (online) {
      try {
        await repo.setAvailable(false);
      } on Object {
        // Signing out never waits on the network; the position goes stale within 2 minutes.
      }
    }
    await session.signOut();
  }

  /// Called by the work screen on app lifecycle changes.
  Future<void> setForeground(bool foreground) async {
    if (_foreground == foreground) return;
    _foreground = foreground;
    if (!foreground) {
      // On duty: keep sharing in the background while the keep-alive runs.
      if (!(_keepAlive.active && (state.value?.online ?? false))) _stopTimer();
      return;
    }
    // Back in front: what changed while away?
    final current = state.value;
    if (current == null) return;
    final generation = _generation;
    final revision = _revision;
    try {
      final courier = await _repo.me();
      // A newer build reads the profile itself; going on or off duty sets its own.
      if (generation != _generation || revision != _revision) return;
      final next = current.copyWith(courier: courier);
      state = AsyncData(next);
      _sync(next, sendNow: true);
    } catch (_) {
      if (generation == _generation && revision == _revision) {
        _sync(current, sendNow: true);
      }
    }
  }

  void _sync(DutyState s, {bool sendNow = false}) {
    if (!s.online) {
      _stopTimer();
      unawaited(_keepAlive.stop());
      return;
    }
    // Android starts a foreground service only while the app is in front.
    if (_foreground && !_keepAlive.active) unawaited(_startKeepAlive());
    if (!_foreground && !_keepAlive.active) {
      _stopTimer();
      return;
    }
    if (_timer == null) {
      _timer = Timer.periodic(ref.read(reportIntervalProvider), (_) => _tick());
      if (sendNow) unawaited(_tick());
    }
  }

  void _stopTimer() {
    _timer?.cancel();
    _timer = null;
  }

  Future<void> _startKeepAlive() async {
    final s = ref.read(deviceStringsProvider).job;
    final keepAlive = _keepAlive;
    try {
      await keepAlive.start(
        title: s.onDutyTitle,
        text: s.onDutyText,
        channelName: s.onDutyChannel,
      );
    } on Object {
      // Without it the app still works in front; sharing pauses in the background.
    }
    // Gone, or signed out, while the service was starting.
    if (!ref.mounted || ref.read(sessionStateProvider).value is! SignedIn) {
      await keepAlive.stop();
    }
  }

  Future<void> _tick() async {
    if (_sending) return;
    final current = state.value;
    if (current == null || !current.online) return _stopTimer();
    _sending = true;
    final generation = _generation;
    final revision = _revision;
    var superseded = false;
    try {
      final fix = await ref.read(locationSourceProvider).current();
      // Stopped while locating.
      if (generation != _generation || _timer == null) {
        superseded = generation != _generation;
        return;
      }
      final sent = await _send(state.value ?? current, fix);
      if (generation != _generation) {
        // Only the server taking the courier off duty must reach the newer build.
        if (!sent.online) return _reread(sent.courier.userId);
        // A refresh while the position was on its way: it did arrive, so the new state says so.
        // A build still under way reads [_lastSent] itself when it ends.
        final now = ref.mounted && !state.isLoading ? state.value : null;
        if (now != null &&
            !sent.reportFailing &&
            now.courier.userId == sent.courier.userId) {
          state = AsyncData(
            now.copyWith(lastSentAt: sent.lastSentAt, reportFailing: false),
          );
        }
        return;
      }
      if (revision != _revision) return;
      state = AsyncData(sent);
    } on LocationUnavailable {
      if (generation != _generation || revision != _revision) return;
      final s = state.value;
      if (s != null) state = AsyncData(s.copyWith(reportFailing: true));
    } on SessionEnded {
      // Nobody listens to the report timer; the session change sends the app to sign-in.
    } finally {
      _sending = false;
      // A newer build asked to send while this one was still locating.
      if (superseded && ref.mounted && _timer != null) unawaited(_tick());
    }
  }

  /// Sends one fix and folds the outcome into the state.
  Future<DutyState> _send(DutyState s, LocationFix fix) async {
    final generation = _generation;
    final repo = _repo;
    try {
      final flag = await repo.report(fix);
      if (flag != null) return s.copyWith(reportFailing: true);
      final now = DateTime.now();
      _lastSent = (courierId: s.courier.userId, at: now);
      return s.copyWith(lastSentAt: now, reportFailing: false);
    } on ServerRejection catch (e) {
      if (e.code == 'COURIER_NOT_ON_DUTY') {
        // The timer and service of a newer build are its own business.
        if (generation == _generation) {
          _stopTimer();
          unawaited(_keepAlive.stop());
        }
        try {
          return s.copyWith(courier: await repo.me(), reportFailing: false);
        } catch (_) {
          return s.copyWith(reportFailing: true);
        }
      }
      return s.copyWith(reportFailing: true, problem: e);
    } on SessionEnded {
      if (generation == _generation) _stopTimer();
      rethrow;
    } catch (_) {
      return s.copyWith(reportFailing: true);
    }
  }
}

final dutyProvider = AsyncNotifierProvider<DutyController, DutyState>(
  DutyController.new,
  retry: (_, _) => null,
);
